import { fireEvent, render, screen } from '@testing-library/react';
import { SessionFacts } from '..';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, values: object) => `${key.replace('composer.facts.', '')} ${Object.values(values).join()}` }),
}));

const FOLDER = 'C:\\Users\\someone\\.minion\\worktrees\\5b8e44c19f03';
const show = (o: Partial<SessionFacts.Props> = {}) => render(<SessionFacts setup={null} skills={[]} branch={null} folder={null} {...o} />);

describe('SessionFacts', () => {
  it('should be nothing when nothing is known', () => {
    expect(show().container.innerHTML).toBe('');
  });

  it('should leave out what is not known', () => {
    show({ folder: '/code/shop' });
    expect(screen.getByRole('button').getAttribute('aria-label')).toBe('folder /code/shop');
    expect(screen.getByRole('button').textContent).toBe('…/shop');
  });

  it('should shorten long values, say them in full, and show all of them after a press', () => {
    show({ skills: ['one', 'two', 'three', 'four'], branch: 'orc/x', folder: FOLDER });
    const line = screen.getByRole('button', { name: `skills one, two, three, four. branch orc/x. folder ${FOLDER}` });
    expect(line.textContent).toBe('one, twomore 2orc/x…/5b8e44c19f03');
    expect(screen.getByTitle(`folder ${FOLDER}`)).toBeTruthy();

    fireEvent.click(line);
    expect(line.getAttribute('aria-expanded')).toBe('true');
    expect(line.textContent).toBe(`one, two, three, fourorc/x${FOLDER}`);
  });

  it('should show the title in a branch of MINION, not the id before it', () => {
    show({ branch: 'minion/2622afd9-8eb6-4532-a583-781bb8c68bd5-build-the-form' });
    expect(screen.getByRole('button').textContent).toBe('minion/…build-the-form');
  });

  it('should say model and effort first', () => {
    show({ setup: 'Opus 5.6, High', folder: '/code/shop' });
    const line = screen.getByRole('button', { name: 'setup Opus 5.6, High. folder /code/shop' });
    expect(line.textContent).toBe('Opus 5.6, High…/shop');
  });

  it('should not count when all skills are named', () => {
    show({ skills: ['one', 'two'] });
    expect(screen.getByRole('button').textContent).toBe('one, two');
  });
});
