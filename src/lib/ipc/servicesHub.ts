import { invokeFlatCommand, isTauriEnvironment } from './core';

export type ServiceRunner =
  | 'npm'
  | 'pnpm'
  | 'yarn'
  | 'bun'
  | 'cargo'
  | 'make'
  | 'node'
  | 'python';

export type ServiceStatus = 'stopped' | 'running' | 'exited' | 'error';

export interface ServiceEntryDto {
  id: string;
  name: string;
  command: string;
  runner: ServiceRunner | string;
  sourceFile: string | null;
  category: string | null;
  status: ServiceStatus | string;
  pid: number | null;
  exitCode: number | null;
  detectedPorts: number[];
  startedAtMs: number | null;
  logCount: number;
}

export interface ServicesHubSnapshotDto {
  workspacePath: string;
  services: ServiceEntryDto[];
}

export interface ServiceLogLineDto {
  tsMs: number;
  stream: 'stdout' | 'stderr' | 'system' | string;
  text: string;
}

export interface ServiceLogsDto {
  serviceId: string;
  status: ServiceStatus | string;
  totalLines: number;
  lines: ServiceLogLineDto[];
}

export async function listServicesHub(workspacePath: string): Promise<ServicesHubSnapshotDto> {
  if (!isTauriEnvironment()) {
    return {
      workspacePath,
      services: [],
    };
  }
  return invokeFlatCommand<ServicesHubSnapshotDto>('services_hub_list', {
    workspacePath,
  });
}

export async function startManagedService(
  workspacePath: string,
  serviceId: string,
  name: string,
  command: string,
  runner: ServiceRunner
): Promise<ServiceEntryDto> {
  return invokeFlatCommand<ServiceEntryDto>('services_hub_start', {
    workspacePath,
    serviceId,
    name,
    command,
    runner,
  });
}

export async function stopManagedService(
  workspacePath: string,
  serviceId: string
): Promise<ServiceEntryDto> {
  return invokeFlatCommand<ServiceEntryDto>('services_hub_stop', {
    workspacePath,
    serviceId,
  });
}

export async function getManagedServiceLogs(
  workspacePath: string,
  serviceId: string,
  tail?: number | null
): Promise<ServiceLogsDto> {
  if (!isTauriEnvironment()) {
    return {
      serviceId,
      status: 'stopped',
      totalLines: 0,
      lines: [],
    };
  }
  return invokeFlatCommand<ServiceLogsDto>('services_hub_logs', {
    workspacePath,
    serviceId,
    tail: tail ?? null,
  });
}
