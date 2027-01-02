import { clock } from 'utils/clock';

describe('clock', () => {
  it('should show minutes and seconds', () => {
    expect([clock(5.9), clock(75), clock(1800)]).toEqual(['0:05', '1:15', '30:00']);
  });
});
