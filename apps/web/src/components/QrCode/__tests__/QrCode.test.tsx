import { render, screen } from '@testing-library/react';
import { QrCode } from '..';

describe('QrCode', () => {
  it('should draw a named image with a quiet zone around the code', () => {
    const { container } = render(<QrCode value="https://pc.example.ts.net/pair#code=abc" label="Pairing code" />);

    const svg = screen.getByRole('img', { name: 'Pairing code' });
    const size = Number(svg.getAttribute('viewBox')!.split(' ')[2]);
    const starts = [...container.querySelector('path')!.getAttribute('d')!.matchAll(/M(\d+) (\d+)/g)].flatMap(([, x, y]) => [Number(x), Number(y)]);
    expect(Math.min(...starts)).toBe(4);
    expect(Math.max(...starts)).toBe(size - 5);
  });
});
