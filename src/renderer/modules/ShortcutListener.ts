export class RendererShortcutListener {
  constructor() {
    this.init();
  }

  private init() {
    window.addEventListener('keydown', this.handleKeyDown);
  }

  private handleKeyDown = async (event: KeyboardEvent) => {
    const isControlPressed = event.ctrlKey || event.metaKey;
    if (!isControlPressed) return;

    if (event.key === '<' || event.key === ',') {
      if (event.key === '<' || (event.shiftKey && event.key === ',')) {
        event.preventDefault();
        await this.adjustOpacity('decrease');
      }
    } else if (event.key === '>' || event.key === '.') {
      if (event.key === '>' || (event.shiftKey && event.key === '.')) {
        event.preventDefault();
        await this.adjustOpacity('increase');
      }
    }
  };

  private async adjustOpacity(direction: 'increase' | 'decrease') {
    try {
      const status = await (window as any).electronAPI.getInitialStatus();
      const currentOpacity = status.opacity;
      let newOpacity = currentOpacity;

      if (direction === 'increase') {
        newOpacity = Math.min(1.0, parseFloat((currentOpacity + 0.1).toFixed(2)));
      } else {
        newOpacity = Math.max(0.1, parseFloat((currentOpacity - 0.1).toFixed(2)));
      }

      if (newOpacity !== currentOpacity) {
        (window as any).electronAPI.changeOpacity(newOpacity);
      }
    } catch (err) {
      console.error('Failed to adjust opacity via shortcut:', err);
    }
  }

  public destroy() {
    window.removeEventListener('keydown', this.handleKeyDown);
  }
}
