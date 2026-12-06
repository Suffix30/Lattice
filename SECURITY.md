# Security policy

## Reporting a vulnerability

Please report security problems in Lattice privately, not in a public issue. Open the repository's **Security** tab and choose **Report a vulnerability**: only you and the maintainer can see the report.

Include what you can of:

- what the problem is and what it lets someone do;
- the steps to reproduce it, and the Lattice version or commit;
- your operating system and how Lattice was started (any `LATTICE_*` settings).

Please don't test against anyone else's machine or data. A local copy of Lattice and the made-up sample are enough to show most problems.

## What counts

Lattice runs on your own computer and drives scanners, so these are the problems that matter most:

- a request that starts, stops or reads a scan without the [launch key](docs/security.md#the-launch-key), or from another website or another computer;
- a scan that gets outside a set's or project's scope rules, the scope file, or the permission box, including through the [AI connection](docs/ai.md);
- text from a scan or an imported file that runs as script in the page, or gets past the content security policy;
- **Follow** or any other route reading a file it should refuse;
- Lattice sending data to a host not listed in [What leaves your machine](README.md#what-leaves-your-machine).

Problems in the scanners themselves (BBOT, nmap and others) belong with their own projects. Exposing Lattice on purpose with `LATTICE_ALLOW_NETWORK=1` is covered in [Security and privacy](docs/security.md).

## Supported versions

Fixes go into the latest release and `main`.

## What happens next

You'll get a reply as soon as the report is read. Once a fix is out, the report can be made public, with credit to you if you want it. There is no bug bounty for Lattice.
