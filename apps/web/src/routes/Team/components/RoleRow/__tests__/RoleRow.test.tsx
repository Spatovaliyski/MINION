import { TEAM_TEMPLATE, newRole, type Role } from '@orc/contracts';
import { fireEvent, render, screen } from '@testing-library/react';
import { account } from '../../../../../testing/fixtures';
import { RoleRow } from '..';

const role: Role = { projectId: 'p1', name: 'tester', ...newRole(TEAM_TEMPLATE[0]!), title: 'Tester', access: 'write', reportsTo: 'lead', contacts: [], active: true, bindings: [] };
const ready = account({ id: 'a1', alias: 'Codex Pro' });
const bound: Role = { ...role, bindings: [{ accountId: 'a1', rank: 0, model: null }] };

const renderRow = (props: Partial<RoleRow.Props> = {}) => {
  const onEdit = vi.fn();
  const view = render(<RoleRow role={bound} roles={[bound]} accounts={[ready]} isCompact={false} isUsed={false} onEdit={onEdit} onDelete={vi.fn()} {...props} />);
  return { ...view, onEdit };
};

describe('RoleRow', () => {
  it.each([
    [{ status: 'expired' as const }, 'team.account.expired'],
    [{ enabled: false }, 'team.account.paused'],
    [{ sandbox: 'needs_setup' as const }, 'team.account.sandbox'],
  ])('should say what is in the way of an account: %j', (state, text) => {
    renderRow({ accounts: [{ ...ready, ...state }] });

    expect(screen.getByText(text)).toBeTruthy();
  });

  it('should offer to choose an account where there is none', () => {
    const { onEdit } = renderRow({ role, roles: [role] });

    expect(screen.getByText('team.card.no_account')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'team.card.edit' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'team.card.choose' }));
    expect(onEdit).toHaveBeenCalled();
  });

  it('should be one button in a narrow window', () => {
    const { onEdit } = renderRow({ isCompact: true });

    expect(screen.getAllByRole('button')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: /Tester/ }));
    expect(onEdit).toHaveBeenCalled();
  });
});
