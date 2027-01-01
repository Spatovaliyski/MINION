import type { DeviceView, InstallableName, InstallView, ProviderId, Settings, SettingsPatch, SetupView, SystemView } from '@orc/contracts';
import { HttpClient } from 'utils/http';

/** The PC the daemon runs on. */
export class MachineService extends HttpClient {
  /** Changes all the time and isn't part of the event stream, so it has to be polled. */
  system(): Promise<SystemView> {
    return this.call('system');
  }

  /** Which programs are installed. */
  setup(): Promise<SetupView> {
    return this.call('setup');
  }

  /** The install that runs, or how the latest one ended. */
  async install(): Promise<InstallView | null> {
    return (await this.call('getInstall')).install;
  }

  startInstall(name: InstallableName): Promise<InstallView> {
    return this.call('startInstall', { body: { name } });
  }

  /** Stops it, or forgets one that has ended. */
  async stopInstall(id: string): Promise<void> {
    await this.call('stopInstall', { params: { id } });
  }

  /** Deletes the copy that MINION installed. */
  async removeProgram(name: ProviderId): Promise<void> {
    await this.call('removeProgram', { params: { name } });
  }

  /** This device, and whether it is the PC itself, where `local` routes work. */
  me(): Promise<{ device: DeviceView; local: boolean }> {
    return this.call('me');
  }

  settings(): Promise<Settings> {
    return this.call('getSettings');
  }

  updateSettings(change: NonNullable<SettingsPatch['general']>): Promise<Settings> {
    return this.call('updateSettings', { body: change });
  }

  /** The PC only. */
  updateMachineSettings(change: NonNullable<SettingsPatch['machine']>): Promise<Settings> {
    return this.call('updateMachineSettings', { body: change });
  }
}
