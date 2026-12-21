// Run before the first paint. This preference belongs to the device, including
// the browser used for Linux remote control, and doesn't require an account.
(() => {
  const key = 'opencluely.fontSize';
  const root = document.documentElement;
  function apply(value) {
    const n = Number(value);
    const size = Number.isInteger(n) && n >= 10 && n <= 20 ? n : 14;
    root.style.fontSize = size + 'px';
    const slider = document.getElementById('appFontSize');
    if (slider) {
      slider.value = size;
      slider.setAttribute('aria-valuetext', size + ' pixels');
      document.getElementById('appFontSizeValue').value = size + ' px';
    }
    window.dispatchEvent(new Event('app-font-change'));
  }

  let saved;
  try { saved = localStorage.getItem(key); } catch { /* storage unavailable */ }
  apply(saved);
  window.addEventListener('storage', event => {
    if (event.key === key || event.key === null) apply(event.newValue);
  });
  document.addEventListener('DOMContentLoaded', () => {
    const slider = document.getElementById('appFontSize');
    if (!slider) return;
    apply(parseInt(root.style.fontSize, 10));
    slider.addEventListener('input', () => {
      apply(slider.value);
      try { localStorage.setItem(key, slider.value); } catch { /* keep the live value */ }
    });
  });
})();
