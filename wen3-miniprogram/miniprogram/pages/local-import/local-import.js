// Publish the project at this HTTPS origin and allowlist it as a WeChat business domain.
const pickerUrl = 'https://muwendeng.github.io/local-excel-picker.html';

Page({
  data: { pickerUrl, unavailable: false },

  receiveWorkbook(event) {
    if (this.delivered) return;
    const messages = event.detail.data;
    const result = Array.isArray(messages) && messages.find(message => message?.type === 'weekly-plan-local-import');
    if (!result) return;
    this.delivered = true;
    this.getOpenerEventChannel().emit('workbookSelected', result);
  },

  loadFailed() {
    this.setData({ unavailable: true });
  },

  goBack() {
    wx.navigateBack();
  },
});
