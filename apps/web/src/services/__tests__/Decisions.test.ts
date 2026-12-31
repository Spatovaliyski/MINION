import { DecisionsService } from 'services/Decisions';
import { installDaemon } from '../../testing/daemon';
import { approval } from '../../testing/fixtures';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('DecisionsService', () => {
  it.each([
    ['decide', (service: DecisionsService) => service.decide(approval(), 'allow'), { decision: 'allow' }],
    ['remember', (service: DecisionsService) => service.remember(approval()), { decision: 'allow', remember: true }],
  ])('should send what %s means', async (_, run, body) => {
    const daemon = installDaemon({ 'POST /api/approvals/ap1': { ok: true } });

    await run(new DecisionsService('http://localhost'));

    expect(daemon.changes()).toEqual([{ call: 'POST /api/approvals/ap1', body }]);
  });
});
