#!/usr/bin/env bun
import { Result } from "@praha/byethrow";
import { syncChrome } from "./chrome-install.ts";
import { handleCliError } from "./errors/index.ts";

const COMMAND_NAME = "monet";
const args = process.argv.slice(2);
const pwa = args.length === 1 && args[0] === "--pwa";
const nativeServer = args.length === 1 && args[0] === "--native-server";

if (args.length > 0 && !pwa && !nativeServer) {
  const { runCliOrThrow } = await import("./cli.ts");
  await runCliOrThrow(args, COMMAND_NAME).catch(handleCliError);
} else {
  const synced = syncChrome("startup");
  if (Result.isFailure(synced)) console.warn(synced.error.message);
  else if (synced.value) console.log(synced.value.message);
  const { serve } = await import("./serve.ts");
  const { loadRuntimeConfig } = await import("./runtime-config.ts");
  const config = loadRuntimeConfig(process.env, pwa);
  await serve(
    nativeServer
      ? { ...config, openBrowser: false, requireToken: true, nativeServer }
      : config,
    Result.isSuccess(synced) ? synced.value?.updatedTo : undefined,
  ).catch(handleCliError);
}
