// The draggable splitter between commit list and detail area (SPEC F2.3). Arrow keys work too.
import { clampDetailHeight } from './listModel';

const KEY_STEP = 24;

export function createSplitter(options: {
  splitter: HTMLElement;
  list: HTMLElement;
  detail: HTMLElement;
  /** Stored height of the detail area, if the user has moved the splitter before. */
  height?: number;
  onResized(height: number): void;
}): void {
  const { splitter, list, detail } = options;
  let wanted = options.height;

  const available = (): number => list.offsetHeight + detail.offsetHeight;
  const apply = (): void => {
    if (wanted !== undefined) {
      detail.style.flexBasis = `${clampDetailHeight(wanted, available())}px`;
    }
  };
  const resize = (height: number): void => {
    wanted = clampDetailHeight(height, available());
    apply();
    options.onResized(wanted);
  };

  splitter.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) {
      return;
    }
    event.preventDefault();
    splitter.setPointerCapture(event.pointerId);
    const startY = event.clientY;
    const startHeight = detail.offsetHeight;
    const move = (moved: PointerEvent): void => resize(startHeight + startY - moved.clientY);
    const end = (): void => {
      splitter.removeEventListener('pointermove', move);
      splitter.removeEventListener('lostpointercapture', end);
    };
    splitter.addEventListener('pointermove', move);
    splitter.addEventListener('lostpointercapture', end);
  });
  splitter.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      resize(detail.offsetHeight + (event.key === 'ArrowUp' ? KEY_STEP : -KEY_STEP));
    }
  });
  splitter.ownerDocument.defaultView?.addEventListener('resize', apply);
  apply();
}
