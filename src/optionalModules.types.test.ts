/// <reference path="./optionalModules.d.ts" />

import type {
  ComputerExecutor,
  ComputerUseHostAdapter,
} from 'src/services/mcp/computerUse/types.js'
import type {
  ComputerExecutor as ReExportedComputerExecutor,
  ComputerUseHostAdapter as ReExportedComputerUseHostAdapter,
} from 'src/services/mcp/computerUse/index.js'

type Assert<T extends true> = T
type IsEqual<A, B> = (<T>() => T extends A ? 1 : 2) extends <
  T,
>() => T extends B ? 1 : 2
  ? true
  : false

type _HostAdapterExecutorIsPublicExecutor = Assert<
  IsEqual<ComputerUseHostAdapter['executor'], ComputerExecutor>
>
type _ExecutorPlatformCoversEverySupportedOs = Assert<
  IsEqual<ComputerExecutor['capabilities']['platform'], 'darwin' | 'win32' | 'linux'>
>
type _ReExportedHostAdapterExecutorIsPublicExecutor = Assert<
  IsEqual<ReExportedComputerUseHostAdapter['executor'], ReExportedComputerExecutor>
>
type _ReExportedExecutorMatchesTypesModule = Assert<
  IsEqual<ReExportedComputerExecutor, ComputerExecutor>
>
