import { mkdirSync } from "node:fs";
import path from "node:path";

import { app, type App, type RelaunchOptions } from "electron";

import { getAppIdentity, type AppEnvironment, type AppIdentity } from "$config/app-identity.js";

import { adoptPreviewProfile, type PreviewProfileAdoption } from "./PreviewProfileAdoption.js";

export interface ElectronAppMetadata {
	readonly appPath: string;
	readonly appVersion: string;
	readonly isPackaged: boolean;
	readonly resourcesPath: string;
	readonly runningUnderArm64Translation: boolean;
}

export function configureAppProfile(
	electronApp: App = app,
	makeDirectory: (directory: string) => void = (directory) => {
		mkdirSync(directory, { recursive: true });
	},
	environment: AppEnvironment = electronApp.isPackaged ? RELEASE_TRACK : "development",
	argv: readonly string[] = process.argv,
	adoptPreview: typeof adoptPreviewProfile = adoptPreviewProfile,
): PreviewProfileAdoption | undefined {
	const identity = getAppIdentity(environment);
	electronApp.setName(identity.productName);
	if (
		argv.some(
			(argument) => argument === "--user-data-dir" || argument.startsWith("--user-data-dir="),
		)
	) {
		return undefined;
	}

	const appData = electronApp.getPath("appData");
	const adoption =
		environment === "preview" ? adoptPreview(appData, identity.userDataName) : undefined;
	const userData = path.join(appData, identity.userDataName);
	makeDirectory(userData);
	electronApp.setPath("userData", userData);
	return adoption;
}

export class ElectronApp {
	constructor(private readonly electronApp: App = app) {}

	get metadata(): ElectronAppMetadata {
		return {
			appPath: this.electronApp.getAppPath(),
			appVersion: this.electronApp.getVersion(),
			isPackaged: this.electronApp.isPackaged,
			resourcesPath: process.resourcesPath,
			runningUnderArm64Translation: this.electronApp.runningUnderARM64Translation === true,
		};
	}

	whenReady(): Promise<void> {
		return this.electronApp.whenReady();
	}

	getPath(name: Parameters<App["getPath"]>[0]): string {
		return this.electronApp.getPath(name);
	}

	requestSingleInstanceLock(): boolean {
		return this.electronApp.requestSingleInstanceLock();
	}

	setIdentity(identity: AppIdentity): void {
		this.electronApp.setName(identity.productName);
		this.electronApp.setAppUserModelId(
			process.platform === "win32" ? identity.windowsAppUserModelId : identity.appBundleId,
		);
	}

	quit(): void {
		this.electronApp.quit();
	}

	exit(code: number): void {
		this.electronApp.exit(code);
	}

	relaunch(options: RelaunchOptions = {}): void {
		this.electronApp.relaunch(options);
	}

	on<TArguments extends unknown[]>(
		eventName: string,
		listener: (...arguments_: TArguments) => void,
	): () => void {
		this.electronApp.on(eventName as never, listener as never);
		return () => {
			this.electronApp.removeListener(eventName as never, listener as never);
		};
	}

	setAsDefaultProtocolClient(
		scheme: string,
		argv: readonly string[] = process.argv,
		execPath: string = process.execPath,
		defaultApp: boolean = process.defaultApp === true,
	): boolean {
		if (defaultApp) {
			const script = argv[1];
			if (!script) return this.electronApp.setAsDefaultProtocolClient(scheme);
			return this.electronApp.setAsDefaultProtocolClient(scheme, execPath, [path.resolve(script)]);
		}
		return this.electronApp.setAsDefaultProtocolClient(scheme);
	}
}
