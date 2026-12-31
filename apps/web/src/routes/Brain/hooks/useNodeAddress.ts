import { useLocation, useNavigate, useSearchParams, type To } from 'react-router';

const PARAM = 'node';

/** The chosen node is part of the address, so it can be linked and left with the back button. */
export function useNodeAddress() {
  const { pathname } = useLocation();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const nodeId = params.get(PARAM);

  const withNode = (id: string | null): To => {
    const next = new URLSearchParams(params);
    if (id === null) next.delete(PARAM);
    else next.set(PARAM, id);
    return { pathname, search: next.toString() };
  };

  return {
    /** As the address has it: the node may be gone from the project. */
    nodeId,
    linkTo: (id: string): To => withNode(id),
    /** Null closes it. Looking around on the map counts as one step for "back". */
    choose: (id: string | null) => {
      if (id !== nodeId) void navigate(withNode(id), { replace: nodeId !== null });
    },
  };
}
