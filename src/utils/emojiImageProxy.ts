/**
 * 酷安 CDN 防盗链兼容：表情图必须经客户端图片代理加载。
 *
 * 酷安图片 CDN（static.coolapk.com）现在要求「图片请求必须携带酷安站内 Referer」：
 *   带 Referer: https://www.coolapk.com/ → 200
 *   不带 Referer（no-referrer）            → 567 拦截页
 * 而正文/评论里的表情是 v-html 直接生成的裸 <img>，受文档级 no-referrer 影响，
 * 请求不带 Referer，全部被 567 拦成裂图。表情面板同理。
 *
 * 改法：把表情图统一改走客户端自带图片代理（原生请求会带酷安 Referer），
 * 拿回 data URL 再显示，不改变其它图片的加载方式。
 */

import { CoolapkTauriAPI } from '../api/coolapk';

const EMOJI_SRC_RE = /^(?:https?:)?\/\/static\.coolapk\.com\/emoticons\//i;
const MAX_CONCURRENT = 4;

const cache = new Map<string, string>();
const pending = new Map<string, Promise<void>>();
let active = 0;
const queue: Array<() => void> = [];

function schedule<T>(task: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const run = () => {
      active += 1;
      task()
        .then(resolve, reject)
        .finally(() => {
          active -= 1;
          const next = queue.shift();
          if (next) next();
        });
    };
    if (active < MAX_CONCURRENT) run();
    else queue.push(run);
  });
}

function shouldProxy(img: HTMLImageElement): boolean {
  const src = img.getAttribute('src') || '';
  if (!src || src.startsWith('data:') || src.startsWith('blob:')) return false;
  return img.classList.contains('coolapk-emoji') || EMOJI_SRC_RE.test(src);
}

async function hydrate(img: HTMLImageElement): Promise<void> {
  if (!img.isConnected || img.dataset.emojiProxy === 'pending' || img.dataset.emojiProxy === 'done') return;
  const src = img.getAttribute('src') || '';
  if (!src) return;

  const cached = cache.get(src);
  if (cached) {
    img.src = cached;
    img.dataset.emojiProxy = 'done';
    return;
  }

  img.dataset.emojiProxy = 'pending';
  let task = pending.get(src);
  if (!task) {
    task = schedule(async () => {
      try {
        const dataUrl = await CoolapkTauriAPI.getImageDataUrl(src);
        if (dataUrl && dataUrl.startsWith('data:image/')) cache.set(src, dataUrl);
      } catch (error) {
        console.warn('表情图片代理加载失败：', src, error);
      } finally {
        pending.delete(src);
      }
    });
    pending.set(src, task);
  }

  await task;
  const dataUrl = cache.get(src);
  if (dataUrl && img.isConnected) {
    img.src = dataUrl;
    img.dataset.emojiProxy = 'done';
  } else {
    img.dataset.emojiProxy = 'failed';
  }
}

function scan(root: ParentNode): void {
  if (typeof root.querySelectorAll !== 'function') return;
  root.querySelectorAll('img').forEach((node) => {
    if (node instanceof HTMLImageElement && shouldProxy(node) && node.dataset.emojiProxy !== 'done') void hydrate(node);
  });
}

/** 在应用启动时调用一次，接管之后所有页面渲染出来的表情图。 */
export function installEmojiImageProxy(): void {
  if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return;

  scan(document);

  const observer = new MutationObserver((records) => {
    for (const record of records) {
      record.addedNodes.forEach((node) => {
        if (node instanceof HTMLImageElement) {
          if (shouldProxy(node)) void hydrate(node);
          return;
        }
        if (node instanceof Element) scan(node);
      });
    }
  });

  observer.observe(document.documentElement, { childList: true, subtree: true });
}
