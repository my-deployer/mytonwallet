class MockQrCode {
  private element!: HTMLElement;

  append(element: HTMLElement) {
    this.element = element;
  }

  update({ data }: { data: string }) {
    this.element.dataset.qrData = data;
  }
}

jest.mock('qr-code-styling', () => ({ __esModule: true, default: MockQrCode }));
