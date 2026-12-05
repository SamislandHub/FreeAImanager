// 先落主题再渲染，避免亮色用户每次启动闪一下黑屏
try {
  var t = localStorage.getItem('fai_theme');
  document.documentElement.dataset.theme = t === 'light' ? 'light' : 'dark';
} catch (e) {
  document.documentElement.dataset.theme = 'dark';
}