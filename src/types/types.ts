import type { Context, ErrorInfo, ReactNode, Usable } from "react";

/**
 * Identifier for an async resource. Can be a string or a tuple/array of
 * dependency values (serialized deterministically, like React Query keys).
 */
export type ResourceId = string | readonly unknown[];

/**
 * Context object passed to resource factory functions (`children`).
 */
export type ResourceContext = {
  signal: AbortSignal;
};

/**
 * Factory function returning a Promise for an async resource.
 */
export type ResourceFactory<T> = (context: ResourceContext) => Promise<T>;

export type BackoffStrategy =
  | "exponential"
  | "linear"
  | ((attempt: number, retryDelay: number) => number);

export type ShouldRetryFn = (error: unknown, attempt: number) => boolean;

export type OnErrorFallback = (error: Error, retry: () => void) => ReactNode;

type CommonCacheProps = {
  cache?: boolean | undefined;
  cacheTTL?: number | undefined;
  cacheVersion?: number | undefined;
  cachePersist?: boolean | undefined;
};

type CommonRetryProps = {
  retry?: boolean | undefined;
  retryCount?: number | undefined;
  retryDelay?: number | undefined;
  retryBackoff?: BackoffStrategy | undefined;
  shouldRetry?: ShouldRetryFn | undefined;
  onRetryFallback?: ((attempt: number) => ReactNode) | undefined;
};

type CommonTimeoutProps = {
  timeouts?: number[] | undefined;
  timeoutFallbacks?: ReactNode[] | undefined;
};

type CommonErrorProps = {
  onError?: OnErrorFallback | undefined;
  onCatch?: ((error: Error, errorInfo: ErrorInfo) => void) | undefined;
};

type CommonBaseProps = {
  fallback?: ReactNode | undefined;
  resourceId?: ResourceId | undefined;
} & CommonCacheProps &
  CommonRetryProps &
  CommonTimeoutProps &
  CommonErrorProps;

/**
 * Server-compatible subset of props (no client-only props or function children).
 */
export type ESServerComponentProps<T> =
  | {
      fallback?: ReactNode | undefined;
      children: Usable<T>;
      onSuccess: (data: T) => ReactNode;
    }
  | {
      fallback?: ReactNode | undefined;
      children?: ReactNode | Usable<ReactNode> | Context<any> | undefined;
      onSuccess?: undefined;
    };

export type ESClientComponentWithOnSuccessContextProps<T> = CommonBaseProps & {
  children: Context<T>;
  onSuccess: (data: T) => ReactNode;
};

export type ESClientComponentWithOnSuccessPromiseProps<T> = CommonBaseProps & {
  children: PromiseLike<T>;
  onSuccess: (data: T) => ReactNode;
};

export type ESClientComponentWithOnSuccessFactoryProps<T> = CommonBaseProps & {
  children: ResourceFactory<T>;
  onSuccess: (data: T) => ReactNode;
};

export type ESClientComponentWithOnSuccessProps<T> =
  | ESClientComponentWithOnSuccessContextProps<T>
  | ESClientComponentWithOnSuccessPromiseProps<T>
  | ESClientComponentWithOnSuccessFactoryProps<T>;

export type ESClientComponentNoOnSuccessContextProps<T extends ReactNode> =
  CommonBaseProps & {
    children: Context<T>;
    onSuccess?: undefined;
  };

export type ESClientComponentNoOnSuccessProps = CommonBaseProps & {
  children?:
    | ReactNode
    | PromiseLike<ReactNode>
    | ResourceFactory<ReactNode>
    | undefined;
  onSuccess?: undefined;
};

export type ESClientComponentProps<T = ReactNode> =
  | ESClientComponentWithOnSuccessProps<T>
  | ESClientComponentNoOnSuccessContextProps<T extends ReactNode ? T : ReactNode>
  | ESClientComponentNoOnSuccessProps;

export type EnhancedSuspenseProps<T = ReactNode> = ESClientComponentProps<T>;

export type EnhancedSuspenseComponent = {
  <T>(props: ESClientComponentWithOnSuccessContextProps<T>): ReactNode;
  <T>(props: ESClientComponentWithOnSuccessPromiseProps<T>): ReactNode;
  <T>(props: ESClientComponentWithOnSuccessFactoryProps<T>): ReactNode;
  <T extends ReactNode>(
    props: ESClientComponentNoOnSuccessContextProps<T>
  ): ReactNode;
  (props: ESClientComponentNoOnSuccessProps): ReactNode;
};

export type UseProps<T> = {
  onSuccess: (data: T) => ReactNode;
  resource: Usable<T>;
};
