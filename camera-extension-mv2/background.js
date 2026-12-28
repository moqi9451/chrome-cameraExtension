// 扩展后台（MV2 持久化后台页）：收到业务页面的拍照请求后，在独立窗口打开拍照页
// 持久化后台页常驻运行，内存 Map 即可靠保存窗口映射
var SRC = 'photo-archive-camera-ext';
var captureWindows = {}; // 拍照窗口 id -> 来源页 tabId

chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
  if (msg && msg.type === 'open-capture' && sender.tab) {
    var tabId = sender.tab.id;
    var url = chrome.runtime.getURL('capture.html') + '?tabId=' + tabId + '&req=' + Date.now();
    chrome.windows.create({
      url: url,
      type: 'popup',
      width: 980,
      height: 780,
      focused: true
    }, function (win) {
      if (win) captureWindows[win.id] = tabId;
    });
    sendResponse({ ok: true });
  }
  return false;
});

// 拍照窗口被直接关闭（未点"使用照片"）时，通知来源页解锁"拍照上传"按钮
chrome.windows.onRemoved.addListener(function (windowId) {
  var tabId = captureWindows[windowId];
  if (tabId === undefined) return;
  delete captureWindows[windowId];
  try {
    chrome.tabs.sendMessage(tabId, { source: SRC, type: 'cancel' }, function () {
      void chrome.runtime.lastError; // 页面可能已关闭，忽略
    });
  } catch (e) { /* 页面可能已关闭 */ }
});
