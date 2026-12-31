import { to__Entity__Status, toWire__Entity__Status } from '../__entity__';

describe('__entity__ mappers', () => {
  it.each([
    ['ACTIVE', 'active'],
    ['ARCHIVED', 'archived'],
    ['SOMETHING_NEW', 'unknown'],
  ])('should map wire status %s to %s', (wire, domain) => {
    expect(to__Entity__Status(wire)).toEqual(domain);
  });

  it.each([
    ['active', 'ACTIVE'],
    ['archived', 'ARCHIVED'],
  ] as const)('should map domain status %s back to %s', (domain, wire) => {
    expect(toWire__Entity__Status(domain)).toEqual(wire);
  });
});
