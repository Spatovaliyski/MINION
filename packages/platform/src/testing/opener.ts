/** Stands in for the daemon: starts one program for the owner and ends at once. Run directly by Node. */
import { ownerEnv, startForOwner } from '../opening.ts';

await startForOwner({ exe: process.execPath, args: ['-e', process.argv[2]!], cwd: process.cwd(), isLauncher: false }, ownerEnv(process.env));
process.exit(0);
