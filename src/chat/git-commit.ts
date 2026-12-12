import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execGit = promisify(execFile);

export const gitCommitOf = async (cwd: string): Promise<string | null> => {
  try {
    const { stdout } = await execGit("git", ["rev-parse", "--verify", "HEAD"], {
      cwd,
      timeout: 2_000,
    });
    return stdout.trim();
  } catch {
    return null;
  }
};
