import { screen } from '@testing-library/react';
import { openApp } from '../app';
import { project, overview } from '../fixtures';

afterEach(() => vi.unstubAllGlobals());

/** What a busy PC does: the answer is there, but reading it takes its time. */
const slowly = (value: unknown) => () => {
  const response = new Response();
  response.text = () => new Promise(done => setTimeout(() => done(JSON.stringify(value)), 150));
  return response;
};

describe('openApp', () => {
  it('should wait until the page has read every answer', async () => {
    await openApp('/projects/p1/settings', {
      'GET /api/auth/me': slowly({ device: { id: 'd1', name: 'Edge', kind: 'local', createdAt: 1, lastSeenAt: 1, revokedAt: null }, local: true }),
      'GET /api/overview': slowly(overview({ projects: [project()] })),
    });
    expect(screen.getByRole('heading', { name: 'projectSettings.title' })).toBeTruthy();
  });

  it('should not wait for a request that is never answered', async () => {
    const from = performance.now();
    await openApp('/projects/p1/settings', { 'GET /api/overview': () => new Promise(() => {}) });
    expect(performance.now() - from).toBeLessThan(3000);
  });
});
