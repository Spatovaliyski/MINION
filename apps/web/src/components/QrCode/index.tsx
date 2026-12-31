import qrcode from 'qrcode-generator';
import cssClasses from './QrCode.scss';

/** Blank modules around the code, which scanners need to find it. */
const QUIET_ZONE = 4;

/** Always dark on white, in both themes: many cameras don't read an inverted code. */
export function QrCode({ value, label }: QrCode.Props) {
  // 0: the smallest size that holds the text.
  const code = qrcode(0, 'M');
  code.addData(value);
  code.make();
  const count = code.getModuleCount();
  const size = count + 2 * QUIET_ZONE;
  let path = '';
  for (let row = 0; row < count; row++) {
    for (let column = 0; column < count; column++) {
      if (code.isDark(row, column)) path += `M${column + QUIET_ZONE} ${row + QUIET_ZONE}h1v1h-1z`;
    }
  }

  return (
    <svg className={cssClasses.code} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={label} shapeRendering="crispEdges">
      <rect className={cssClasses.paper} width={size} height={size} />
      <path className={cssClasses.ink} d={path} />
    </svg>
  );
}

export namespace QrCode {
  export interface Props {
    /** The text a camera reads. */
    value: string;
    label: string;
  }
}
