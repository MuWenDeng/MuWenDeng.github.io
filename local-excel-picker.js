(() => {
  'use strict';

  const input = document.getElementById('local-file');
  const choose = document.getElementById('local-choose');
  const status = document.getElementById('local-status');
  const fallback = document.getElementById('web-fallback');
  const bridge = window.wx?.miniProgram;

  function showStatus(message, error = false) {
    status.textContent = message;
    status.hidden = !message;
    status.classList.toggle('error', error);
  }

  if (!bridge || !window.WeeklyCore) {
    showStatus('请在周计划整理小程序中打开文件选择页。', true);
    fallback.hidden = false;
    return;
  }

  bridge.getEnv(({ miniprogram }) => {
    choose.disabled = !miniprogram;
    if (!miniprogram) {
      showStatus('请从周计划整理小程序进入，或在网页版打开 Excel。');
      fallback.hidden = false;
    }
  });

  choose.addEventListener('click', () => input.click());
  input.addEventListener('change', async () => {
    const file = input.files[0];
    input.value = '';
    if (!file) return;
    if (!/\.xlsx$/i.test(file.name) || file.size > 25 * 1024 * 1024) {
      showStatus('请选择 25 MB 以内的 .xlsx 文件。', true);
      return;
    }
    choose.disabled = true;
    showStatus('正在读取 Excel…');
    try {
      const { rows, warnings } = await window.WeeklyCore.workbook.readRows(await file.arrayBuffer());
      // Only the parsed worksheet data needs to cross back into the mini program.
      bridge.postMessage({ data: { type: 'weekly-plan-local-import', name: file.name, size: file.size, rows, warnings } });
      bridge.navigateBack({
        delta: 1,
        fail() {
          showStatus('可点左上角返回，把已读取的工作计划带回小程序。');
        },
      });
    } catch (error) {
      const message = error instanceof RangeError ? '此文件无法读取，请用 Excel 或 WPS 另存为 .xlsx 后重试。'
        : error.message || '无法读取此 Excel，请重新选择。';
      showStatus(message, true);
      choose.disabled = false;
    }
  });
})();
