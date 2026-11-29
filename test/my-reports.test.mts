import { describe, it } from 'mocha';
import { expect } from 'chai';
import { myReportsFiltersSchema } from '@/modules/reports/schemas';

describe('myReportsFiltersSchema', () => {
  it('applies defaults and caps limit', () => {
    const parsed = myReportsFiltersSchema.parse({});
    expect(parsed.limit).to.equal(20);
    expect(parsed.offset).to.equal(0);
  });

  it('accepts valid pagination values', () => {
    const parsed = myReportsFiltersSchema.parse({ limit: 10, offset: 30 });
    expect(parsed).to.deep.equal({ limit: 10, offset: 30 });
  });

  it('rejects invalid values', () => {
    expect(() => myReportsFiltersSchema.parse({ limit: 0 })).to.throw();
    expect(() => myReportsFiltersSchema.parse({ limit: 51 })).to.throw();
    expect(() => myReportsFiltersSchema.parse({ offset: -1 })).to.throw();
  });
});
