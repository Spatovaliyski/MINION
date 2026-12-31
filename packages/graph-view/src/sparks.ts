import { createRandom } from './random.ts';

/** Above this, a big graph turns into a swarm and the eye finds no single spark any more. */
export const SPARK_LIMIT = 46;

export interface Spark {
  link: number;
  /** Way travelled, from the first node of the link or, with `reverse`, from the second. */
  distance: number;
  reverse: boolean;
  speed: number;
}

export interface Sparks {
  /** Moves everything on and returns the sparks to draw. The array is reused. */
  step(seconds: number): readonly Spark[];
  setActive(links: readonly number[]): void;
}

export const sparkCount = (links: number): number => Math.min(links, SPARK_LIMIT, Math.round(1 + 2.3 * Math.sqrt(links)));

const ACTIVE_SHARE = 0.75;

export const createSparks = (lengths: readonly number[]): Sparks => {
  const random = createRandom(`sparks ${lengths.length}`);
  let active: readonly number[] = [];
  const sparks: Spark[] = [];
  const pickLink = (): number =>
    active.length && random() < ACTIVE_SHARE ? active[Math.floor(random() * active.length)]! : Math.floor(random() * lengths.length);
  const pick = (): Omit<Spark, 'distance'> => {
    let link = pickLink();
    // Two sparks close together on an idle link look like a fault. On an active one they show how busy it is.
    const isFull = (): boolean => sparks.filter(spark => spark.link === link).length >= (active.includes(link) ? 2 : 1);
    for (let i = 0; i < 6 && isFull(); i++) link = pickLink();
    return { link, reverse: random() < 0.5, speed: 70 + random() * 95 };
  };
  while (sparks.length < sparkCount(lengths.length)) {
    const start = pick();
    sparks.push({ ...start, distance: random() * lengths[start.link]! });
  }
  return {
    step: seconds => {
      for (const spark of sparks) {
        spark.distance += spark.speed * seconds;
        if (spark.distance > lengths[spark.link]!) Object.assign(spark, pick(), { distance: 0 });
      }
      return sparks;
    },
    setActive: links => {
      active = links.filter(link => link < lengths.length);
    },
  };
};
