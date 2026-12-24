// 同步加载,避免主题闪烁(CSP 禁止内联脚本,所以单独成文件)
(function () {
  var pref = localStorage.getItem('fs_theme') || 'system';
  var dark = pref === 'dark' || (pref === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  var m = document.querySelector('meta[name=theme-color]');
  if (m) m.content = dark ? '#14161c' : '#f6f7fb';
})();
