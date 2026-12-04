// Imported for its side effect at the top of index.ts, before any module can
// add a BackHandler listener (src/lib/back-claim).
import { installBackClaim } from './back-claim';

installBackClaim();
