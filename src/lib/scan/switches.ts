/** The two switches an owner sets at launch to stop Lattice scanning. */
export const SCAN_OFF = "Scanning was turned off with LATTICE_SCAN=off.";
export const MONITOR_OFF = "Watches were turned off with LATTICE_MONITOR=off.";

export const scanOff = () => process.env.LATTICE_SCAN === "off";
export const monitorOff = () => process.env.LATTICE_MONITOR === "off";
