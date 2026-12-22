import { expect } from 'chai';
import Sinon from 'sinon';
import type { Display } from 'electron';
import { screen as electronScreen } from 'electron';
import {
  fitEarlyWindowBounds,
  getWindowSizeToSave,
  isOnScreen,
} from './window-manager';

function makeDisplay(
  x: number,
  y: number,
  width: number,
  height: number
): Display {
  const size = { width, height };
  return {
    accelerometerSupport: 'unknown',
    bounds: { x, y, ...size },
    colorDepth: 24,
    colorSpace: '',
    depthPerComponent: 8,
    detected: true,
    displayFrequency: 60,
    id: x,
    internal: false,
    label: '',
    maximumCursorSize: { width: 0, height: 0 },
    monochrome: false,
    nativeOrigin: { x, y },
    rotation: 0,
    scaleFactor: 1,
    size,
    touchSupport: 'unknown',
    workArea: { x, y, ...size },
    workAreaSize: size,
  };
}

describe('window-manager', function () {
  let sandbox: Sinon.SinonSandbox;

  beforeEach(function () {
    sandbox = Sinon.createSandbox();
  });

  afterEach(function () {
    sandbox.restore();
  });

  describe('fitEarlyWindowBounds', function () {
    const defaults = { width: 1432, height: 810 };
    const earlyBounds = { x: 0, y: 0, ...defaults };

    it('clamps a default size to the work area of the early window', function () {
      const display = makeDisplay(0, 0, 1366, 768);
      const getDisplay = sandbox
        .stub(electronScreen, 'getDisplayMatching')
        .returns({
          ...display,
          workArea: { x: 0, y: 28, width: 1366, height: 740 },
        });

      expect(fitEarlyWindowBounds(defaults, earlyBounds)).to.deep.equal({
        width: 1366,
        height: 740,
      });
      expect(getDisplay.firstCall.args[0]).to.deep.equal(earlyBounds);
    });

    it('clamps saved dimensions on one display and preserves its position', function () {
      sandbox
        .stub(electronScreen, 'getAllDisplays')
        .returns([makeDisplay(-1280, 0, 1280, 850)]);
      const saved = { ...defaults, x: -1280, y: 20 };
      expect(fitEarlyWindowBounds(saved, earlyBounds, true)).to.deep.equal({
        ...saved,
        width: 1280,
      });
    });

    it('fits a saved size at 0,0 to the largest connected work area', function () {
      sandbox
        .stub(electronScreen, 'getAllDisplays')
        .returns([
          makeDisplay(0, 0, 1920, 1036),
          makeDisplay(1920, 0, 2560, 1380),
        ]);
      const saved = { x: 0, y: 0, width: 2400, height: 1300 };
      expect(fitEarlyWindowBounds(saved, earlyBounds, true)).to.deep.equal(
        saved
      );
      expect(
        fitEarlyWindowBounds({ ...saved, width: 3000 }, earlyBounds, true)
      ).to.deep.equal({ ...saved, width: 2560 });
    });

    it('keeps a saved size that fits a smaller but wider display', function () {
      sandbox
        .stub(electronScreen, 'getAllDisplays')
        .returns([
          makeDisplay(0, 0, 1920, 1200),
          makeDisplay(1920, 0, 1440, 2560),
        ]);
      const saved = { width: 1800, height: 1000 };
      expect(fitEarlyWindowBounds(saved, earlyBounds, true)).to.deep.equal(
        saved
      );
    });

    it('keeps the minimum dimensions on a smaller work area', function () {
      sandbox
        .stub(electronScreen, 'getDisplayMatching')
        .returns(makeDisplay(0, 0, 800, 600));

      expect(fitEarlyWindowBounds(defaults, earlyBounds)).to.deep.equal({
        width: Number(process.env.COMPASS_MIN_WIDTH ?? 1025),
        height: Number(process.env.COMPASS_MIN_HEIGHT ?? 640),
      });
    });

    it('keeps a saved size and position that fit', function () {
      sandbox
        .stub(electronScreen, 'getAllDisplays')
        .returns([makeDisplay(0, 0, 1920, 1080)]);
      const saved = { x: 10, y: 20, width: 1280, height: 720 };

      expect(fitEarlyWindowBounds(saved, earlyBounds, true)).to.deep.equal(
        saved
      );
    });
  });

  describe('getWindowSizeToSave', function () {
    it('keeps the preferred size until the restored window is resized', function () {
      const saved = { width: 2400, height: 1300 };
      const initial = { width: 1366, height: 740 };
      const restored = { saved, initial };
      expect(getWindowSizeToSave({ ...initial }, restored)).to.deep.equal(
        saved
      );
      const resized = { width: 1250, height: 720 };
      expect(getWindowSizeToSave(resized, restored)).to.deep.equal(resized);
    });
  });

  describe('isOnScreen', function () {
    it('returns true when the window is fully within the primary display', function () {
      sandbox
        .stub(electronScreen, 'getAllDisplays')
        .returns([makeDisplay(0, 0, 1920, 1080)]);

      expect(isOnScreen({ x: 100, y: 100, width: 1200, height: 800 })).to.be
        .true;
    });

    it('returns false when the window is entirely off the right edge (secondary monitor gone)', function () {
      sandbox
        .stub(electronScreen, 'getAllDisplays')
        .returns([makeDisplay(0, 0, 1920, 1080)]);

      expect(isOnScreen({ x: 3000, y: 200, width: 1200, height: 800 })).to.be
        .false;
    });

    it('returns false when the window is above the top edge', function () {
      sandbox
        .stub(electronScreen, 'getAllDisplays')
        .returns([makeDisplay(0, 0, 1920, 1080)]);

      expect(isOnScreen({ x: 100, y: -900, width: 1200, height: 800 })).to.be
        .false;
    });

    it('returns true when the window is on a still-connected secondary display', function () {
      sandbox
        .stub(electronScreen, 'getAllDisplays')
        .returns([
          makeDisplay(0, 0, 1920, 1080),
          makeDisplay(1920, 0, 2560, 1440),
        ]);

      expect(isOnScreen({ x: 2000, y: 100, width: 1200, height: 800 })).to.be
        .true;
    });

    it('returns false when less than 100px of the window is visible on the right edge of a single display', function () {
      sandbox
        .stub(electronScreen, 'getAllDisplays')
        .returns([makeDisplay(0, 0, 1920, 1080)]);

      // Window starts at x=1870, only 50px overlap with the 1920-wide display
      expect(isOnScreen({ x: 1870, y: 100, width: 1200, height: 800 })).to.be
        .false;
    });

    it('returns false when the window straddles two displays with less than 100px visible on each', function () {
      sandbox
        .stub(electronScreen, 'getAllDisplays')
        .returns([
          makeDisplay(0, 0, 1920, 1080),
          makeDisplay(1920, 0, 1920, 1080),
        ]);

      // Window is 100px wide centered on the boundary: 50px on each display
      expect(isOnScreen({ x: 1870, y: 100, width: 100, height: 800 })).to.be
        .false;
    });

    it('returns true when exactly 100px of the window overlaps a display', function () {
      sandbox
        .stub(electronScreen, 'getAllDisplays')
        .returns([makeDisplay(0, 0, 1920, 1080)]);

      // Left edge at x=1820, so exactly 100px overlap — should pass
      expect(isOnScreen({ x: 1820, y: 100, width: 1200, height: 800 })).to.be
        .true;
    });
  });
});
