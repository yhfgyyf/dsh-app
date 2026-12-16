import type { ChildProcess } from 'node:child_process'
export type DesktopHostChild = ChildProcess
export interface DesktopHostChannel {
  attach(child: DesktopHostChild, host: { stopping(): boolean; fail(error: Error): void }): (message: unknown) => boolean
}
