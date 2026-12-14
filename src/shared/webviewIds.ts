// Element IDs of the webview markup. The host (src/vscode/logPanel.ts) writes the markup with
// these IDs, the webview (src/webview/main.ts) looks them up. Shared, so that both sides agree.
export const WEBVIEW_IDS = {
  toolbar: 'toolbar',
  title: 'title',
  search: 'search',
  scope: 'scope',
  refresh: 'refresh',
  fetch: 'fetch',
  status: 'status',
  error: 'error',
  list: 'list',
  splitter: 'splitter',
  detail: 'detail',
  commitInfo: 'commit-info',
  fileList: 'file-list',
} as const;
