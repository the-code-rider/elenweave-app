function createPanelFrame(node, fallbackTitle) {
  const root = document.createElement('div');
  root.className = 'ew-panel ew-html-preview';

  const header = document.createElement('div');
  header.className = 'ew-node-header';
  header.dataset.ewDrag = 'true';
  header.dataset.ewSelect = 'true';
  header.dataset.ewLink = 'true';

  const title = document.createElement('span');
  title.textContent = resolveTitle(node, fallbackTitle);

  const meta = document.createElement('span');
  meta.className = 'ew-header-meta';

  const syncBtn = document.createElement('button');
  syncBtn.className = 'ew-preview-pill';
  syncBtn.type = 'button';
  syncBtn.textContent = 'Sync HTML';
  syncBtn.title = 'Sync HTML from linked CodeSnippet';

  const anchor = document.createElement('span');
  anchor.className = 'ew-link-anchor';
  anchor.dataset.ewLink = 'true';
  anchor.title = 'Link';

  header.append(title, meta, syncBtn, anchor);

  const body = document.createElement('div');
  body.className = 'ew-node-body ew-html-preview-body';

  root.append(header, body);
  return { root, body, titleEl: title, syncBtn };
}

function resolveTitle(node, fallbackTitle) {
  return node?.props?.title || node?.data?.title || fallbackTitle || 'HTML Preview';
}

function buildPreviewDocument(html, nodeId, enableContextBridge) {
  const safeHtml = String(html || '');
  const safeNodeId = String(nodeId || '');
  const bridgeScript = enableContextBridge
    ? [
      '<script>',
      '(function(){',
      `  var BRIDGE_TYPE = 'ew-html-preview-contextmenu-v1';`,
      `  var NODE_ID = ${JSON.stringify(safeNodeId)};`,
      "  window.addEventListener('contextmenu', function(event){",
      '    try {',
      '      if (event.defaultPrevented) return;',
      "      window.parent.postMessage({ type: BRIDGE_TYPE, nodeId: NODE_ID, clientX: event.clientX, clientY: event.clientY }, '*');",
      '      event.preventDefault();',
      '    } catch (err) {',
      '      // Ignore bridge errors; parent will handle fallback behavior.',
      '    }',
      '  }, false);',
      '})();',
      '<\/script>'
    ].join('\n')
    : '';
  return [
    '<!doctype html>',
    '<html>',
    '<head>',
    '<meta charset="utf-8" />',
    '<meta name="viewport" content="width=device-width, initial-scale=1" />',
    '<style>',
    'html,body{margin:0;padding:0;font-family:ui-sans-serif,system-ui,Segoe UI,Arial,sans-serif;}',
    'body{background:transparent;color:#111;line-height:1.5;}',
    'img,video,svg{max-width:100%;height:auto;}',
    '</style>',
    '</head>',
    '<body>',
    safeHtml,
    bridgeScript,
    '</body>',
    '</html>'
  ].join('');
}

export function render({ node }) {
  const { root, body, titleEl, syncBtn } = createPanelFrame(node, 'HTML Preview');

  const placeholder = document.createElement('div');
  placeholder.className = 'ew-html-preview-placeholder';
  placeholder.textContent = 'Paste HTML to preview.';

  const frame = document.createElement('iframe');
  frame.className = 'ew-html-preview-frame';
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.setAttribute('referrerpolicy', 'no-referrer');

  const dragRail = document.createElement('div');
  dragRail.className = 'ew-html-preview-drag-rail';
  dragRail.dataset.ewDrag = 'true';
  dragRail.dataset.ewSelect = 'true';
  dragRail.dataset.ewLink = 'true';
  dragRail.title = 'Drag node';

  const edgeTop = document.createElement('div');
  edgeTop.className = 'ew-html-preview-edge is-top';
  const edgeRight = document.createElement('div');
  edgeRight.className = 'ew-html-preview-edge is-right';
  const edgeBottom = document.createElement('div');
  edgeBottom.className = 'ew-html-preview-edge is-bottom';
  const edgeLeft = document.createElement('div');
  edgeLeft.className = 'ew-html-preview-edge is-left';
  const cornerNE = document.createElement('div');
  cornerNE.className = 'ew-html-preview-edge is-corner is-ne';
  const cornerNW = document.createElement('div');
  cornerNW.className = 'ew-html-preview-edge is-corner is-nw';
  const cornerSE = document.createElement('div');
  cornerSE.className = 'ew-html-preview-edge is-corner is-se';
  const cornerSW = document.createElement('div');
  cornerSW.className = 'ew-html-preview-edge is-corner is-sw';

  body.append(placeholder, frame, dragRail, edgeTop, edgeRight, edgeBottom, edgeLeft, cornerNE, cornerNW, cornerSE, cornerSW);

  syncBtn.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (typeof window.elenweaveSyncHtmlPreview === 'function') {
      window.elenweaveSyncHtmlPreview(node?.id || '');
    }
  });

  const update = (next) => {
    titleEl.textContent = resolveTitle(next, 'HTML Preview');
    const html = next?.data?.html ?? next?.props?.html ?? next?.text ?? '';
    const hasHtml = String(html || '').trim().length > 0;
    const nodeId = next?.id || node?.id || '';
    const enableContextBridge = typeof window.elenweaveOpenNodeContextMenu === 'function';
    placeholder.hidden = hasHtml;
    frame.hidden = !hasHtml;
    frame.srcdoc = hasHtml ? buildPreviewDocument(html, nodeId, enableContextBridge) : '';
  };

  update(node);
  return { el: root, update };
}
