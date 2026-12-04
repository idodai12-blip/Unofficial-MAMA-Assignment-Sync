/** Shadow DOM toast banner for mama.mta.ac.il/my/ */

let toastHost: HTMLElement | null = null;
let toastEl: HTMLElement | null = null;
let hideTimer: ReturnType<typeof setTimeout> | null = null;

const STYLES = `
  :host {
    all: initial;
    position: fixed;
    bottom: 1.5rem;
    left: 1.5rem;
    z-index: 2147483647;
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif;
  }

  .toast {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    padding: 0.75rem 1.1rem;
    border-radius: 10px;
    box-shadow: 0 4px 20px rgba(0,0,0,0.18);
    font-size: 0.95rem;
    line-height: 1.4;
    max-width: 340px;
    color: #1a1a1a;
    background: #fff;
    direction: rtl;
    text-align: right;
    transition: opacity 0.3s ease, transform 0.3s ease;
    opacity: 0;
    transform: translateY(10px);
    pointer-events: none;
  }

  .toast.visible {
    opacity: 1;
    transform: translateY(0);
    pointer-events: auto;
  }

  .toast.success  { border-right: 4px solid #22c55e; }
  .toast.info     { border-right: 4px solid #3b82f6; }
  .toast.warning  { border-right: 4px solid #f59e0b; }
  .toast.error    { border-right: 4px solid #ef4444; }

  .icon { font-size: 1.1rem; flex-shrink: 0; }
  .msg  { flex: 1; }

  .close {
    background: none;
    border: none;
    cursor: pointer;
    color: #888;
    font-size: 1rem;
    padding: 0 0 0 0.3rem;
    line-height: 1;
    flex-shrink: 0;
  }
  .close:hover { color: #333; }
`;

type ToastType = 'success' | 'info' | 'warning' | 'error';

const ICONS: Record<ToastType, string> = {
  success: '✅',
  info: 'ℹ️',
  warning: '⚠️',
  error: '❌',
};

function ensureToast(): { host: HTMLElement; shadow: ShadowRoot; toast: HTMLElement } {
  if (!toastHost || !document.body.contains(toastHost)) {
    toastHost = document.createElement('div');
    toastHost.setAttribute('data-mama-toast', '');
    document.body.appendChild(toastHost);
    const shadow = toastHost.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    style.textContent = STYLES;
    shadow.appendChild(style);

    toastEl = document.createElement('div');
    toastEl.className = 'toast';
    shadow.appendChild(toastEl);
  }

  const shadow = toastHost!.shadowRoot!;
  const toast = toastEl ?? shadow.querySelector<HTMLElement>('.toast')!;
  return { host: toastHost!, shadow, toast };
}

/**
 * Shows a toast notification on the MAMA page.
 * @param message - Hebrew or English message text
 * @param type - 'success' | 'info' | 'warning' | 'error'
 * @param durationMs - Auto-hide after ms (0 = no auto-hide)
 */
export function showToast(
  message: string,
  type: ToastType = 'info',
  durationMs: number = 5000,
): void {
  const { toast } = ensureToast();

  // Clear existing timer
  if (hideTimer !== null) {
    clearTimeout(hideTimer);
    hideTimer = null;
  }

  // Set content
  toast.className = `toast ${type}`;
  toast.innerHTML = `
    <span class="icon">${ICONS[type]}</span>
    <span class="msg">${escapeHtml(message)}</span>
    <button class="close" aria-label="סגור">×</button>
  `;

  toast.querySelector('.close')?.addEventListener('click', () => hideToast());

  // Trigger transition
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      toast.classList.add('visible');
    });
  });

  if (durationMs > 0) {
    hideTimer = setTimeout(hideToast, durationMs);
  }
}

export function hideToast(): void {
  if (!toastEl) return;
  toastEl.classList.remove('visible');
  if (hideTimer !== null) {
    clearTimeout(hideTimer);
    hideTimer = null;
  }
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
