// 扩展后台（MV3 Service Worker）：收到业务页面的拍照请求后，在独立窗口打开拍照页
const SRC = 'photo-archive-camera-ext';

// 拍照窗口 id -> 来源页 tabId 的映射
// MV3 的 Service Worker 会被回收，优先用 storage.session 持久化（Chrome 102+），老版本降级为内存 Map
const memoryMap = new Map();
const sessionStore = (chrome.storage && chrome.storage.session) ? chrome.storage.session : null;

async function getMap() {
  if (!sessionStore) return memoryMap;
  try {
    const data = await sessionStore.get('captureWindows');
    return (data && data.captureWindows) ? data.captureWindows : {};
  } catch (e) {
    return {};
  }
}
async function setMap(map) {
  if (!sessionStore) return; // 内存模式已在调用处直接修改
  try {
    await sessionStore.set({ captureWindows: map });
  } catch (e) { /* 存储失败仅影响关闭通知，忽略 */ }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.type === 'open-capture' && sender.tab) {
    const tabId = sender.tab.id;
    const url = chrome.runtime.getURL('capture.html') + '?tabId=' + tabId + '&req=' + Date.now();
    chrome.windows.create({ url: url, type: 'popup', width: 980, height: 780, focused: true }, (win) => {
      if (win) {
        getMap().then((map) => {
          map[win.id] = tabId;
          return setMap(map);
        }).catch(() => {});
      }
    });
    sendResponse({ ok: true });
  }
  return false;
});

// 拍照窗口被直接关闭（未点"使用照片"）时，通知来源页解锁"拍照上传"按钮
chrome.windows.onRemoved.addListener((windowId) => {
  getMap().then((map) => {
    const tabId = map[windowId];
    if (tabId === undefined) return;
    delete map[windowId];
    return setMap(map).then(() => {
      try {
        chrome.tabs.sendMessage(tabId, { source: SRC, type: 'cancel' }, () => {
          void chrome.runtime.lastError; // 页面可能已关闭，忽略
        });
      } catch (e) { /* 页面可能已关闭 */ }
    });
  }).catch(() => {});
});
