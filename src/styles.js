// Panel styling. Injected once as a single <style> element.
//
// Kept as a template string rather than a stylesheet file because the
// userscript has to ship as one file with no fetches. Class names are all
// cp-prefixed so nothing collides with the storefront's own CSS.

const PANEL_CSS = `
#cp-filter-panel {
  position: fixed;
  bottom: 20px;
  right: 20px;
  width: 284px;
  max-height: 70vh;
  background: #fff;
  border: 1px solid #ccc;
  border-radius: 6px;
  box-shadow: 0 2px 14px rgba(0,0,0,0.18);
  z-index: 999999;
  font-family: Arial, Helvetica, sans-serif;
  font-size: 12px;
  color: #333;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  -webkit-user-select: none;
  user-select: none;
}
#cp-filter-panel.cp-collapsed {
  width: auto;
  max-height: none;
  overflow: visible;
}
#cp-filter-panel.cp-collapsed .cp-tab-bar,
#cp-filter-panel.cp-collapsed .cp-actions,
#cp-filter-panel.cp-collapsed .cp-controls,
#cp-filter-panel.cp-collapsed .cp-tab-content,
#cp-filter-panel.cp-collapsed .cp-footer,
#cp-filter-panel.cp-collapsed .cp-mode-bar,
#cp-filter-panel.cp-collapsed .cp-price-bar {
  display: none;
}
#cp-filter-panel .cp-drag-handle {
  cursor: move;
  touch-action: none;
  display: flex;
  align-items: center;
  padding: 6px 8px;
  border-bottom: 1px solid #ddd;
  background: #f5f5f5;
  border-radius: 6px 6px 0 0;
  gap: 4px;
  flex-shrink: 0;
  min-height: 32px;
}
#cp-filter-panel.cp-collapsed .cp-drag-handle {
  border-radius: 6px;
  border-bottom: none;
}
#cp-filter-panel .cp-collapse-btn,
#cp-filter-panel .cp-copy-btn,
#cp-filter-panel .cp-action-btn,
#cp-filter-panel .cp-font-btn {
  cursor: pointer;
  background: none;
  border: 1px solid #ccc;
  border-radius: 3px;
  padding: 2px 6px;
  font-size: 11px;
  line-height: 1.4;
  color: #555;
  white-space: nowrap;
}
#cp-filter-panel .cp-collapse-btn:hover,
#cp-filter-panel .cp-copy-btn:hover,
#cp-filter-panel .cp-action-btn:hover,
#cp-filter-panel .cp-font-btn:hover {
  background: #e8e8e8;
}
#cp-filter-panel .cp-font-controls {
  display: flex;
  gap: 2px;
  align-items: center;
}
#cp-filter-panel .cp-font-controls .cp-font-btn {
  flex-shrink: 0;
}
#cp-filter-panel .cp-action-btn.cp-active {
  background: #2e7d32;
  color: #fff;
  border-color: #1b5e20;
}
#cp-filter-panel .cp-action-btn.cp-active:hover {
  background: #1b5e20;
}
#cp-filter-panel .cp-action-btn.cp-enabled-btn {
  min-width: 38px;
  font-weight: 700;
}
#cp-filter-panel .cp-tab-bar {
  display: flex;
  overflow-x: auto;
  border-bottom: 1px solid #ddd;
  background: #fafafa;
  flex-shrink: 0;
}
#cp-filter-panel .cp-tab {
  padding: 6px 10px;
  cursor: pointer;
  white-space: nowrap;
  flex-shrink: 0;
  font-size: 11px;
  font-weight: 600;
  color: #666;
  border-bottom: 2px solid transparent;
  transition: color 0.15s, border-color 0.15s;
}
#cp-filter-panel .cp-tab-count {
  margin-left: auto;
  padding: 6px 10px;
  font-weight: 400;
  opacity: 0.7;
  white-space: nowrap;
  text-align: right;
  flex-shrink: 0;
}
#cp-filter-panel .cp-tab:hover {
  color: #1976D2;
}
#cp-filter-panel .cp-tab.active {
  color: #1565C0;
  border-bottom-color: #1E88E5;
}
#cp-filter-panel .cp-actions {
  display: flex;
  gap: 4px;
  padding: 6px 8px;
  border-bottom: 1px solid #ddd;
  flex-wrap: wrap;
  flex-shrink: 0;
}
#cp-filter-panel .cp-controls {
  display: flex;
  gap: 4px;
  padding: 6px 8px;
  border-bottom: 1px solid #ddd;
  flex-shrink: 0;
}
#cp-filter-panel .cp-controls button {
  flex: 1;
  font-size: 11px;
  padding: 3px 0;
  cursor: pointer;
  background: none;
  border: 1px solid #ccc;
  border-radius: 3px;
  color: #555;
}
#cp-filter-panel .cp-controls button:hover {
  background: #e8e8e8;
}
#cp-filter-panel .cp-tab-content {
  overflow-y: auto;
  max-height: 300px;
  flex: 1;
  padding: 4px 0;
}
#cp-filter-panel .cp-checkbox-item {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 2px 10px;
  cursor: pointer;
  font-size: 11px;
}
#cp-filter-panel .cp-checkbox-item:hover {
  background: #f0f4f8;
}
#cp-filter-panel .cp-checkbox-item.cp-zero-visible {
  opacity: 0.45;
}
#cp-filter-panel .cp-checkbox-item input[type="checkbox"] {
  margin: 0;
  flex-shrink: 0;
}
#cp-filter-panel .cp-value-label {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
#cp-filter-panel .cp-checkbox-item .filter-count {
  font-size: 10px;
  color: #888;
  flex-shrink: 0;
}
#cp-filter-panel .cp-range-section {
  padding: 6px 10px;
  border-bottom: 1px solid #eee;
}
#cp-filter-panel .cp-range-title {
  font-weight: 600;
  font-size: 11px;
  margin-bottom: 4px;
}
#cp-filter-panel .cp-range-values {
  display: flex;
  justify-content: space-between;
  font-size: 10px;
  color: #666;
  margin-bottom: 2px;
}
#cp-filter-panel .cp-range-wrapper {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
#cp-filter-panel .cp-range-wrapper input[type="range"] {
  width: 100%;
}
#cp-filter-panel .cp-range-section button {
  margin-top: 3px;
  font-size: 10px;
  padding: 2px 6px;
  cursor: pointer;
  background: none;
  border: 1px solid #ccc;
  border-radius: 3px;
  color: #555;
}
#cp-filter-panel .cp-no-data {
  padding: 10px;
  font-size: 11px;
  color: #888;
  text-align: center;
}
#cp-filter-panel .cp-purged-header,
#cp-filter-panel .cp-ignored-header {
  padding: 6px 10px 2px;
  font-size: 10px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: #888;
  border-top: 1px solid #eee;
}
#cp-filter-panel .cp-purged-item .cp-value-label {
  color: #999;
  text-decoration: line-through;
}
#cp-filter-panel .cp-restore-btn {
  font-size: 10px;
  padding: 1px 5px;
  cursor: pointer;
  background: none;
  border: 1px solid #ccc;
  border-radius: 3px;
  color: #555;
}
#cp-filter-panel .cp-footer {
  display: flex;
  gap: 8px;
  padding: 5px 8px;
  border-top: 1px solid #ddd;
  font-size: 10px;
  flex-shrink: 0;
}
#cp-filter-panel .cp-footer a {
  color: #1976D2;
  text-decoration: none;
}
#cp-filter-panel .cp-footer a:hover {
  text-decoration: underline;
}
#cp-filter-panel .cp-preview-chip {
  background: #1565C0;
  color: #fff;
  border-radius: 3px;
  padding: 2px 6px;
  font-size: 10px;
  cursor: pointer;
  white-space: nowrap;
  max-width: 90px;
  overflow: hidden;
  text-overflow: ellipsis;
}
#cp-filter-panel .cp-mode-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 8px;
  border-top: 1px solid #ddd;
  background: #fafafa;
  font-size: 10px;
  flex-shrink: 0;
}
#cp-filter-panel .cp-mode-bar .cp-mode-label {
  color: #666;
  flex-shrink: 0;
}
#cp-filter-panel .cp-mode-toggle {
  flex: 1;
  display: flex;
  border: 1px solid #bbb;
  border-radius: 3px;
  overflow: hidden;
}
#cp-filter-panel .cp-mode-toggle button {
  flex: 1;
  border: none;
  background: #fff;
  padding: 3px 4px;
  font-size: 10px;
  cursor: pointer;
  color: #555;
}
#cp-filter-panel .cp-mode-toggle button.cp-active {
  background: #1565C0;
  color: #fff;
}
#cp-filter-panel .cp-price-bar {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 5px 8px;
  border-top: 1px solid #ddd;
  font-size: 10px;
  flex-wrap: wrap;
  flex-shrink: 0;
}
#cp-filter-panel .cp-price-bar button {
  font-size: 10px;
  padding: 2px 6px;
  cursor: pointer;
  background: none;
  border: 1px solid #ccc;
  border-radius: 3px;
  color: #555;
}
#cp-filter-panel .cp-price-bar button.cp-active {
  background: #6A1B9A;
  color: #fff;
  border-color: #4A148C;
}
#cp-filter-panel .cp-price-bar .cp-price-status {
  flex-basis: 100%;
  color: #888;
  font-size: 10px;
}
#cp-filter-panel .cp-price-status.cp-price-error {
  color: #c62828;
}
#cp-filter-panel .cp-unknown {
  opacity: 0.6;
  font-style: italic;
}
.cp-injected-details {
  margin: 6px 0 4px;
  padding: 6px 8px;
  border-left: 3px solid #1E88E5;
  background: #f5f8fc;
  font-size: 11px;
  line-height: 1.45;
  color: #444;
}
.cp-injected-details-fields {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 1px 8px;
  margin: 0 0 4px;
}
.cp-injected-details-fields dt {
  font-weight: 700;
  color: #555;
}
.cp-injected-details-fields dd {
  margin: 0;
}
.cp-injected-details-description {
  margin: 0;
}
#cp-context-menu {
  position: fixed;
  background: #fff;
  border: 1px solid #bbb;
  border-radius: 4px;
  box-shadow: 0 2px 10px rgba(0,0,0,0.2);
  z-index: 1000000;
  font-family: Arial, Helvetica, sans-serif;
  font-size: 11px;
  padding: 3px 0;
  min-width: 150px;
  display: none;
}
#cp-context-menu .cp-context-item {
  padding: 4px 12px;
  cursor: pointer;
  white-space: nowrap;
}
#cp-context-menu .cp-context-item:hover {
  background: #f0f4f8;
}
#cp-context-menu .cp-context-danger {
  color: #c62828;
}
#cp-context-menu .cp-context-warn {
  color: #e65100;
}
#cp-context-menu .cp-context-heading {
  padding: 4px 12px 2px;
  color: #888;
  font-size: 10px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
}
#cp-context-menu .cp-context-sku {
  padding: 2px 12px 5px;
  color: #333;
  font-family: monospace;
  font-size: 10px;
  border-bottom: 1px solid #eee;
  margin-bottom: 2px;
}
#cp-context-menu .cp-context-disabled {
  color: #999;
  cursor: default;
}
#cp-context-menu .cp-context-disabled:hover {
  background: none;
}
`;

function injectStyles() {
  if (document.getElementById('cigarpage-filter-styles')) return;
  const style = document.createElement('style');
  style.id = 'cigarpage-filter-styles';
  style.textContent = PANEL_CSS;
  (document.head || document.documentElement).appendChild(style);
}
