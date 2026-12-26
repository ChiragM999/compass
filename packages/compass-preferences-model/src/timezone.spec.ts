import { expect } from 'chai';
import {
  getTimezones,
  getSystemTimezone,
  getTimezoneOptions,
  getUtcOffset,
  isSupportedTimezone,
  timezoneObservesDaylightSavings,
} from './timezone';
import {
  BUILTIN_DATE_SHORTCUTS,
  resolveDateRange,
  validateDateShortcuts,
} from './date-shortcuts';
import {
  getPreferencesValidator,
  storedUserPreferencesProps,
} from './preferences-schema';

function filterSystemTimezone(...candidates: string[]): string {
  const timeZone = candidates.find((tz) => tz !== getSystemTimezone());
  if (!timeZone) {
    throw new Error('No suitable timezone for this test');
  }
  return timeZone;
}

describe('timezone', function () {
  describe('getTimezones', function () {
    it('lists UTC first and the system timezone second', function () {
      expect(getTimezones()[0]).to.equal('UTC');
      if (getSystemTimezone() !== 'UTC') {
        expect(getTimezones()[1]).to.equal(getSystemTimezone());
      }
    });

    it('does not contain duplicates', function () {
      expect(new Set(getTimezones()).size).to.equal(getTimezones().length);
    });
  });

  describe('isSupportedTimezone', function () {
    it('accepts known timezones', function () {
      expect(isSupportedTimezone('UTC')).to.equal(true);
      expect(isSupportedTimezone('Europe/Berlin')).to.equal(true);
    });

    it('rejects unknown timezones', function () {
      expect(isSupportedTimezone('Not/AZone')).to.equal(false);
      expect(isSupportedTimezone('')).to.equal(false);
    });

    it('accepts timezones that are not in the TIMEZONES list but are still valid', function () {
      expect(isSupportedTimezone('America/Indiana/Indianapolis')).to.equal(
        true
      );
      expect(isSupportedTimezone('Asia/Kolkata')).to.equal(true);
    });
  });

  describe('getUtcOffset', function () {
    it('reports UTC as a signed zero offset rather than GMT', function () {
      expect(getUtcOffset('UTC')).to.equal('UTC+00:00');
    });

    it('formats offsets with a UTC prefix', function () {
      // Testing against a timezone that does not observe daylight
      // savings to avoid flakiness in the test.
      expect(getUtcOffset('Africa/Algiers')).to.equal('UTC+01:00');
      expect(getUtcOffset('Pacific/Marquesas')).to.equal('UTC-09:30');
    });
  });

  describe('timezoneObservesDaylightSavings', function () {
    it('detects northern hemisphere daylight savings', function () {
      expect(timezoneObservesDaylightSavings('Europe/Berlin')).to.equal(true);
      expect(timezoneObservesDaylightSavings('America/New_York')).to.equal(
        true
      );
    });

    it('detects southern hemisphere daylight savings', function () {
      expect(timezoneObservesDaylightSavings('Australia/Sydney')).to.equal(
        true
      );
      expect(timezoneObservesDaylightSavings('Pacific/Auckland')).to.equal(
        true
      );
    });

    it('returns false for timezones without daylight savings', function () {
      expect(timezoneObservesDaylightSavings('UTC')).to.equal(false);
      expect(timezoneObservesDaylightSavings('Africa/Algiers')).to.equal(false);
      expect(timezoneObservesDaylightSavings('America/Phoenix')).to.equal(
        false
      );
    });
  });

  describe('getTimezoneOptions', function () {
    it('returns one option per supported timezone', function () {
      expect(Object.keys(getTimezoneOptions())).to.deep.equal(getTimezones());
    });

    it('labels UTC without an offset prefix', function () {
      expect(getTimezoneOptions()['UTC']).to.deep.equal({
        label: 'UTC+00:00',
        description: 'Coordinated Universal Time',
        glyph: undefined,
      });
    });

    it('labels other timezones with their offset', function () {
      expect(getTimezoneOptions()['Africa/Algiers'].label).to.equal(
        '(UTC+01:00) - Africa/Algiers'
      );
    });

    it('marks daylight savings timezones with a glyph and description', function () {
      const timeZone = filterSystemTimezone(
        'Europe/Berlin',
        'America/New_York'
      );
      expect(getTimezoneOptions()[timeZone].glyph).to.equal('Sun');
      expect(getTimezoneOptions()[timeZone].description).to.equal(
        'Observes daylight savings.'
      );
    });

    it('leaves non-daylight-savings timezones without a glyph', function () {
      const timeZone = filterSystemTimezone(
        'Africa/Algiers',
        'America/Phoenix'
      );
      expect(getTimezoneOptions()[timeZone].glyph).to.equal(undefined);
    });

    it('describes the system timezone', function () {
      if (getSystemTimezone() === 'UTC') {
        return this.skip();
      }
      expect(getTimezoneOptions()[getSystemTimezone()].description).to.equal(
        "Your system's timezone"
      );
    });
  });

  describe('timezone preference validator', function () {
    const { validator } = storedUserPreferencesProps.timezone;

    it('defaults to UTC', function () {
      expect(validator.parse(undefined)).to.equal('UTC');
    });

    it('accepts supported timezones', function () {
      expect(validator.parse('Europe/Berlin')).to.equal('Europe/Berlin');
    });

    it('rejects unknown timezones', function () {
      expect(() => validator.parse('Not/AZone')).to.throw(
        'Not a supported IANA timezone name'
      );
    });
  });
});

describe('date shortcuts', function () {
  const [today, lastSevenDays, thisMonth, last168Hours] =
    BUILTIN_DATE_SHORTCUTS;

  it('keeps calendar ranges in the selected zone through DST', function () {
    const now = new Date('2026-03-08T15:00Z');
    expect(resolveDateRange(today, 'America/New_York', now)).to.deep.equal({
      from: new Date('2026-03-08T05:00Z'),
      to: new Date('2026-03-09T04:00Z'),
    });
    expect(
      resolveDateRange(lastSevenDays, 'America/New_York', now)
    ).to.deep.equal({
      from: new Date('2026-03-02T05:00Z'),
      to: new Date('2026-03-09T04:00Z'),
    });
    expect(
      resolveDateRange(last168Hours, 'America/New_York', now)
    ).to.deep.equal({
      from: new Date('2026-03-01T15:00Z'),
      to: now,
    });
  });

  it('anchors the month in the local year and rejects skipped dates', function () {
    expect(
      resolveDateRange(thisMonth, 'Asia/Kolkata', new Date('2025-12-31T20:00Z'))
    ).to.deep.equal({
      from: new Date('2025-12-31T18:30Z'),
      to: new Date('2026-01-31T18:30Z'),
    });
    expect(
      resolveDateRange(today, 'Pacific/Apia', new Date('2011-12-29T19:00Z'))
    ).to.be.undefined;
    expect(resolveDateRange(today, 'Not/AZone', new Date('2026-01-01'))).to.be
      .undefined;
  });

  it('validates normalized names and rejects invalid stored offsets', function () {
    const row = { name: ' Yesterday ', unit: 'day', start: -1, end: 0 };
    expect(
      validateDateShortcuts({ version: 1, items: [row] })?.items[0].name
    ).to.equal('Yesterday');
    expect(
      validateDateShortcuts({
        version: 1,
        items: [row, { ...row, name: 'yesterday' }],
      })
    ).to.be.undefined;
    expect(
      validateDateShortcuts({
        version: 1,
        items: [{ ...row, name: ' TODAY ' }],
      })
    ).to.be.undefined;
    const invalid = {
      dateShortcuts: { version: 1, items: [{ ...row, start: -3661 }] },
    };
    expect(getPreferencesValidator().safeParse(invalid).success).to.equal(
      false
    );
    expect(
      getPreferencesValidator({ recoverDateShortcuts: true }).parse(invalid)
        .dateShortcuts
    ).to.deep.equal({
      version: 1,
      items: [],
    });
  });
});
