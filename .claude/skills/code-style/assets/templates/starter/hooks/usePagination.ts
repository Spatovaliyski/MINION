import * as React from 'react';

/** The app's pagination contract: lists past a page size go through this. */
export function usePagination(defaultPageSize: number) {
  const [currentPage, setCurrentPage] = React.useState(0);
  const [pageSize, setPageSize] = React.useState(defaultPageSize);

  return {
    currentPage,
    setCurrentPage,
    pageSize,
    setPageSize,
    offset: currentPage * pageSize,
  };
}
