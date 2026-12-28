// 拍照页逻辑：扩展页面属于安全上下文，getUserMedia 可在 http 部署下正常调用
(() => {
  'use strict';

  const SRC = 'photo-archive-camera-ext';
  const qs = new URLSearchParams(location.search);
  const tabId = parseInt(qs.get('tabId'), 10);

  const $ = (id) => document.getElementById(id);
  const video = $('video');
  const photo = $('photo');
  const overlay = $('overlay');
  const resBadge = $('res');
  const deviceRow = $('deviceRow');
  const deviceSelect = $('deviceSelect');
  const btnStart = $('btnStart');
  const btnCapture = $('btnCapture');
  const btnRetake = $('btnRetake');
  const btnUse = $('btnUse');
  const btnCancel = $('btnCancel');
  const hint = $('hint');

  let stream = null;
  let devices = [];
  let deviceId = '';
  let blob = null;
  let previewUrl = '';
  let sending = false;

  // 读取上次使用的摄像头
  chrome.storage.local.get(['deviceId'], (r) => {
    deviceId = (r && r.deviceId) || '';
    startCamera();
  });

  /* ---- 工具函数 ---- */
  function setOverlay(text, isErr) {
    if (!text) {
      overlay.classList.add('hidden');
      return;
    }
    overlay.textContent = text;
    overlay.classList.toggle('error', !!isErr);
    overlay.classList.remove('hidden');
  }
  function showHint(text, isErr) {
    hint.textContent = text || '';
    hint.classList.toggle('error', !!isErr);
  }
  function showButtons(mode) {
    btnStart.classList.toggle('hidden', mode !== 'idle');
    btnCapture.classList.toggle('hidden', mode !== 'ready');
    btnRetake.classList.toggle('hidden', mode !== 'captured');
    btnUse.classList.toggle('hidden', mode !== 'captured');
  }
  function mapError(err) {
    const map = {
      NotAllowedError: '摄像头权限被拒绝，请在弹窗中允许访问摄像头后重试。',
      PermissionDeniedError: '摄像头权限被拒绝，请允许访问摄像头。',
      NotFoundError: '未检测到可用摄像头设备，请确认绿联摄像头已连接。',
      DevicesNotFoundError: '未检测到可用摄像头设备。',
      NotReadableError: '摄像头被其他程序占用或硬件异常，请关闭其他使用摄像头的应用后重试。',
      TrackStartError: '摄像头启动失败，可能被其他程序占用。',
      OverconstrainedError: '当前摄像头不支持所请求的参数。',
      SecurityError: '安全限制导致摄像头无法调用。',
      AbortError: '摄像头启动被中断，请重试。'
    };
    return map[err && err.name] || ('摄像头调用失败：' + ((err && (err.message || err.name)) || '未知错误'));
  }

  /* ---- 摄像头控制 ---- */
  function stopCamera() {
    if (stream) {
      stream.getTracks().forEach((t) => t.stop());
      stream = null;
    }
    video.srcObject = null;
  }

  function refreshDevices() {
    if (!(navigator.mediaDevices && navigator.mediaDevices.enumerateDevices)) {
      devices = [];
      return Promise.resolve();
    }
    return navigator.mediaDevices.enumerateDevices()
      .then((list) => {
        devices = list.filter((d) => d.kind === 'videoinput');
        deviceSelect.innerHTML = '';
        devices.forEach((d) => {
          const opt = document.createElement('option');
          opt.value = d.deviceId;
          opt.textContent = d.label || '摄像头';
          deviceSelect.appendChild(opt);
        });
        if (deviceId) deviceSelect.value = deviceId;
        deviceRow.classList.toggle('hidden', devices.length < 2);
      })
      .catch(() => { devices = []; });
  }

  function startCamera() {
    stopCamera();
    photo.classList.add('hidden');
    photo.removeAttribute('src');
    video.classList.remove('hidden'); // 重拍时把预览 video 重新显示出来（拍照后曾被隐藏）
    resBadge.classList.add('hidden');
    showHint('');
    showButtons('idle');
    setOverlay('正在启动摄像头…');

    if (!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia)) {
      setOverlay('扩展环境异常，无法访问摄像头 API。', true);
      return;
    }

    // 按 2K 请求分辨率，浏览器协商到设备支持的最高档
    const videoConstraint = deviceId
      ? { deviceId: { exact: deviceId }, width: { ideal: 2560 }, height: { ideal: 1440 } }
      : { width: { ideal: 2560 }, height: { ideal: 1440 } };

    navigator.mediaDevices.getUserMedia({ audio: false, video: videoConstraint })
      .then((s) => {
        stream = s;
        video.srcObject = s;
        video.play().catch(() => {});
        showButtons('ready');
        setOverlay('');
        return refreshDevices().then(() => {
          const track = s.getVideoTracks()[0];
          const settings = (track && track.getSettings) ? track.getSettings() : {};
          const activeId = settings.deviceId || '';
          // 默认设备不是绿联 UGREEN 时自动切换过去
          if (!deviceId) {
            const ugreen = devices.find((d) => /ugreen/i.test(d.label || ''));
            if (ugreen && activeId && activeId !== ugreen.deviceId) {
              deviceId = ugreen.deviceId;
              chrome.storage.local.set({ deviceId: deviceId });
              startCamera();
              return;
            }
          }
          if (activeId) {
            deviceId = activeId;
            chrome.storage.local.set({ deviceId: activeId });
          }
        });
      })
      .catch((err) => {
        if (err && err.name === 'OverconstrainedError' && deviceId) {
          // 记住的设备已拔出，退回默认设备重试
          deviceId = '';
          chrome.storage.local.set({ deviceId: '' });
          startCamera();
          return;
        }
        setOverlay(mapError(err), true);
        showButtons('idle');
      });
  }

  /* ---- 拍照 / 重拍 ---- */
  function takePhoto() {
    if (!video.videoWidth) {
      setOverlay('摄像头尚未就绪', true);
      return;
    }
    // 按视频流原始分辨率抓帧（2K 流可得 2560×1440 照片）
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
    canvas.toBlob((b) => {
      if (!b) {
        setOverlay('拍照失败，请重试', true);
        return;
      }
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      blob = b;
      previewUrl = URL.createObjectURL(b);
      photo.src = previewUrl;
      photo.classList.remove('hidden');
      video.classList.add('hidden');
      setOverlay('');
      showButtons('captured');
      btnUse.disabled = false; // 拍照成功后启用"使用照片"
      stopCamera(); // 拍照后先释放摄像头
    }, 'image/jpeg', 0.92);
  }

  function retake() {
    if (previewUrl) {
      URL.revokeObjectURL(previewUrl);
      previewUrl = '';
    }
    blob = null;
    btnUse.disabled = true;
    startCamera();
  }

  /* ---- 回传照片给业务页面 ---- */
  function usePhoto() {
    if (!blob || sending) return;
    if (!tabId) {
      showHint('缺少来源页面参数，请从业务页面点击"拍照上传"发起。', true);
      return;
    }
    sending = true;
    btnUse.disabled = true;
    btnUse.textContent = '回传中…';
    showHint('');
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      const b64 = dataUrl.indexOf(',') > -1 ? dataUrl.split(',')[1] : '';
      chrome.tabs.sendMessage(tabId, { source: SRC, type: 'photo', b64: b64 }, () => {
        if (chrome.runtime.lastError) {
          sending = false;
          btnUse.disabled = false;
          btnUse.textContent = '使用照片';
          showHint('回传失败：' + chrome.runtime.lastError.message + '，请确认原页面未关闭。', true);
          return;
        }
        window.close();
      });
    };
    reader.onerror = () => {
      sending = false;
      btnUse.disabled = false;
      btnUse.textContent = '使用照片';
      showHint('照片读取失败，请重拍。', true);
    };
    reader.readAsDataURL(blob);
  }

  /* ---- 事件绑定 ---- */
  video.addEventListener('loadedmetadata', () => {
    if (video.videoWidth) {
      resBadge.textContent = video.videoWidth + '×' + video.videoHeight;
      resBadge.classList.remove('hidden');
    }
  });
  btnStart.addEventListener('click', startCamera);
  btnCapture.addEventListener('click', takePhoto);
  btnRetake.addEventListener('click', retake);
  btnUse.addEventListener('click', usePhoto);
  btnCancel.addEventListener('click', () => window.close());
  btnRefresh.addEventListener('click', () => {
    refreshDevices();
  });
  deviceSelect.addEventListener('change', () => {
    deviceId = deviceSelect.value;
    chrome.storage.local.set({ deviceId: deviceId });
    startCamera();
  });

  window.addEventListener('beforeunload', () => {
    stopCamera();
    if (previewUrl) URL.revokeObjectURL(previewUrl);
  });
})();
