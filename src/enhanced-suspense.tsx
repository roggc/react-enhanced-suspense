import type {
  EnhancedSuspenseComponent,
  EnhancedSuspenseProps,
  ESClientComponentProps,
  ESServerComponentProps,
} from "./types/types.js";
import ESServerComponent from "./e-s-server-component.js";
import ESClientComponent from "./e-s-client-component.js";

/**
 * Enhanced React 19 `Suspense` component supporting async resource factories,
 * deterministic `resourceId` refetching, retries with backoff, progressive
 * timeout fallbacks, error boundaries with manual retry, and caching.
 *
 * @see https://www.npmjs.com/package/react-enhanced-suspense
 * @see https://react.dev/reference/react/Suspense
 */
const EnhancedSuspenseImpl = <T,>(props: EnhancedSuspenseProps<T>) => {
  const {
    onError,
    onCatch,
    timeouts,
    resourceId,
    children,
    retry,
    cache,
  } = props;

  const isClientComponent =
    (Array.isArray(timeouts) && timeouts.length > 0) ||
    onError !== undefined ||
    onCatch !== undefined ||
    resourceId !== undefined ||
    Boolean(retry) ||
    Boolean(cache) ||
    typeof children === "function";

  if (isClientComponent) {
    return <ESClientComponent {...(props as ESClientComponentProps<T>)} />;
  }

  return (
    <ESServerComponent
      {...({
        fallback: props.fallback,
        children: props.children,
        onSuccess: props.onSuccess,
      } as ESServerComponentProps<T>)}
    />
  );
};

const EnhancedSuspense = EnhancedSuspenseImpl as EnhancedSuspenseComponent;

export default EnhancedSuspense;
