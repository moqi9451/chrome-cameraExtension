// 内容脚本：业务页面 ↔ 扩展 的消息桥
// 页面通过 window.postMessage 通信（避免 externally_connectable 对站点来源的硬编码限制）
(() => {
  'use strict';
  if (window.__photoArchiveCameraExt) return; // 防止重复注入
  window.__photoArchiveCameraExt = true;

  const SRC = 'photo-archive-camera-ext';

  // 接收业务页面消息
  window.addEventListener('message', (e) => {
    const msg = e && e.data;
    if (!msg || msg.source !== SRC) return;

    if (msg.type === 'ping') {
      // 页面探测扩展是否已安装
      window.postMessage({ source: SRC, type: 'pong' }, '*');
    } else if (msg.type === 'request') {
      // 转发给扩展后台，由后台打开拍照窗口
      try {
        chrome.runtime.sendMessage({ type: 'open-capture' }, () => {
          if (chrome.runtime.lastError) {
            window.postMessage({
              source: SRC,
              type: 'error',
              msg: /Extension context invalidated/i.test(chrome.runtime.lastError.message)
                ? '扩展刚更新过，请刷新本页面后重新拍照'
                : '扩展通信失败：' + chrome.runtime.lastError.message
            }, '*');
          }
        });
      } catch (err) {
        const errText = (err && err.message) || String(err);
        window.postMessage({
          source: SRC,
          type: 'error',
          msg: /Extension context invalidated/i.test(errText)
            ? '扩展刚更新过，请刷新本页面后重新拍照'
            : '扩展通信异常：' + errText
        }, '*');
      }
    }
  });

  // 接收拍照页回传 / 窗口关闭通知，转发给业务页面
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg && msg.source === SRC && msg.type === 'photo' && msg.b64) {
      window.postMessage({ source: SRC, type: 'photo', b64: msg.b64 }, '*');
      // 必须同步应答，否则拍照页的 sendMessage 回调会收到 "message port closed" 错误
      sendResponse({ ok: true });
    } else if (msg && msg.source === SRC && msg.type === 'cancel') {
      // 拍照窗口被直接关闭（未点"使用照片"），通知页面解锁
      window.postMessage({ source: SRC, type: 'cancel' }, '*');
      sendResponse({ ok: true });
    }
  });
})();
