import { useCallback, useState } from "react";

/**
 * Shared incremental pagination state for long lists (History, Vocab).
 */
export function usePagination(pageSize = 40) {
  const [visibleCount, setVisibleCount] = useState(pageSize);
  const reset = useCallback(() => setVisibleCount(pageSize), [pageSize]);
  const loadMore = useCallback(() => setVisibleCount((c) => c + pageSize), [pageSize]);
  return { visibleCount, loadMore, reset, pageSize };
}
