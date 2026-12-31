import { render, screen } from '@testing-library/react';
import { Markdown } from '..';

const show = (text: string) => render(<Markdown text={text} />).container;

describe('Markdown', () => {
  it('should format text and move headings below those of the page', () => {
    const view = show('# Plan\n\n- **one**\n- `two`');

    expect(screen.getByRole('heading', { level: 3 }).textContent).toBe('Plan');
    expect(view.querySelector('li strong')!.textContent).toBe('one');
    expect(view.querySelector('code')!.textContent).toBe('two');
  });

  it('should show HTML as text', () => {
    const view = show('<img src=x onerror=alert(1)> <script>alert(1)</script>\n\n<b>hi</b>');

    expect(view.querySelector('img, script, b')).toBeNull();
    expect(view.textContent).toContain('<script>');
  });

  it('should open web links outside the app without a way back into it', () => {
    show('[docs](https://example.com/a)');

    const link = screen.getByRole('link');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
  });

  it.each(['[x](javascript:alert(1))', '[x](src/app.ts)', '[x](/settings)', '[x](data:text/html,hi)'])('should not link %s', text => {
    show(text);

    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByText('x')).toBeTruthy();
  });

  it('should never load an image', () => {
    const view = show('![logo](https://example.com/a.png?secret=1)');

    expect(view.querySelector('img')).toBeNull();
    expect(screen.getByRole('link', { name: 'logo' })).toBeTruthy();
  });
});

describe('Markdown tables, task lists and strikethrough', () => {
  it('should draw a table in a box that can be scrolled with the keyboard', () => {
    const view = show('| File | Lines |\n| --- | --- |\n| a.ts | 3 |');

    expect(screen.getByRole('columnheader', { name: 'File' })).toBeTruthy();
    expect(view.querySelector('table')!.parentElement!.tabIndex).toBe(0);
  });

  it('should say in words which tasks are done', () => {
    const view = show('- [x] built\n- [ ] tested');

    expect(screen.getByRole('img', { name: 'common.task_done' })).toBeTruthy();
    expect(screen.getByRole('img', { name: 'common.task_open' })).toBeTruthy();
    expect(view.querySelector('input')).toBeNull();
  });

  it('should strike through what has two tildes, and leave a single one alone', () => {
    const view = show('~~gone~~ takes ~5 to ~10 minutes');

    expect(view.querySelectorAll('del')).toHaveLength(1);
    expect(view.textContent).toContain('~5 to ~10');
  });
});
