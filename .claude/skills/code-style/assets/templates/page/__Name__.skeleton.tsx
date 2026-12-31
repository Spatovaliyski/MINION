import { Skeleton } from '{{designSystem}}';
import * as React from 'react';
import cssClasses from './__Name__.skeleton.scss';

/** Mirrors the page layout so the swap to content doesn't jump. */
export const Loading = () => (
  <div className={cssClasses.page}>
    <Loading.Bar />
    <Loading.List />
  </div>
);

Loading.Bar = () => (
  <div className={cssClasses.bar}>
    <Skeleton type="box" width="180px" height={34} />
  </div>
);

Loading.List = () => (
  <div className={cssClasses.list}>
    {[0, 1, 2].map(i => (
      <Skeleton key={i} type="box" width="100%" height={48} />
    ))}
  </div>
);
