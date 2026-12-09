"use client";

import { Component } from "react";
import type { ErrorInfo, ReactNode } from "react";
import type { OnErrorFallback } from "./types/types.js";

type ErrorBoundaryProps = {
  onError: OnErrorFallback;
  onCatch?: ((error: Error, errorInfo: ErrorInfo) => void) | undefined;
  onRetry?: (() => void) | undefined;
  resetKey?: string | number | undefined;
  children: ReactNode;
};

type ErrorBoundaryState = {
  hasError: boolean;
  error: Error | null;
  prevResetKey: string | number | undefined;
};

class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      error: null,
      prevResetKey: props.resetKey,
    };
  }

  static getDerivedStateFromError(error: unknown): Partial<ErrorBoundaryState> {
    return {
      hasError: true,
      error: error instanceof Error ? error : new Error(String(error)),
    };
  }

  static getDerivedStateFromProps(
    props: ErrorBoundaryProps,
    state: ErrorBoundaryState
  ): Partial<ErrorBoundaryState> | null {
    if (props.resetKey !== state.prevResetKey) {
      return {
        hasError: false,
        error: null,
        prevResetKey: props.resetKey,
      };
    }
    return null;
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo): void {
    const normalized = error instanceof Error ? error : new Error(String(error));
    this.props.onCatch?.(normalized, errorInfo);
  }

  private handleRetry = (): void => {
    this.props.onRetry?.();
    this.setState({ hasError: false, error: null });
  };

  render() {
    if (this.state.hasError && this.state.error) {
      return this.props.onError(this.state.error, this.handleRetry);
    }
    return this.props.children;
  }
}

export default ErrorBoundary;
