import { Component, type ComponentType, type ErrorInfo, type ReactNode } from 'react'
import type { FlowErrorFallbackProps } from './context.ts'

export interface FlowErrorBoundaryProps {
  fallback: ComponentType<FlowErrorFallbackProps>
  /** Another key renders the children afresh */
  resetKey?: unknown
  onError?: (error: unknown, errorInfo: ErrorInfo) => void
  /** Called before the children render again */
  onRetry?: () => void
  children?: ReactNode
}

type Failure = { hasFailed: false } | { hasFailed: true; error: unknown }

/** Keeps a Flow component that throws from taking the rest of the page with it */
export class FlowErrorBoundary extends Component<FlowErrorBoundaryProps, Failure> {
  override state: Failure = { hasFailed: false }

  static getDerivedStateFromError(error: unknown): Failure {
    return { hasFailed: true, error }
  }

  override componentDidCatch(error: unknown, errorInfo: ErrorInfo) {
    this.props.onError?.(error, errorInfo)
  }

  override componentDidUpdate({ resetKey }: FlowErrorBoundaryProps) {
    if (this.state.hasFailed && resetKey !== this.props.resetKey) this.reset()
  }

  reset() {
    this.setState({ hasFailed: false })
  }

  retry = () => {
    this.props.onRetry?.()
    this.reset()
  }

  override render() {
    const { children, fallback: Fallback } = this.props
    if (!this.state.hasFailed) return children
    return <Fallback error={this.state.error} retry={this.retry} />
  }
}
