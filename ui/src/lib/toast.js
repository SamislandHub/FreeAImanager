const listeners = new Set();
let timer = null;

export function toast(msg) {
  if (!msg) return;
  listeners.forEach((fn) => fn(msg));
  clearTimeout(timer);
  timer = setTimeout(() => listeners.forEach((fn) => fn('')), 1800);
}

export function onToast(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}