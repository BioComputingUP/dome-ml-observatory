# Security

## Reporting a problem

Email **[contact@dome-ml.org](mailto:contact@dome-ml.org)** with "security" in the subject line.
Please do not open a public issue for something that could be exploited. Say what you found, how
to reproduce it and what it affects. We will reply to confirm we have the report and say what
happens next.

A credential found in this repository or its history counts: report it the same way.

## What is exposed

- The service is read-only. The API never writes to the database, and there are no accounts,
  logins or user-submitted content.
- The website is static files. It stores nothing about a visitor beyond what the
  [privacy page](https://observatory.dome-ml.org/about/privacy) describes.
- This repository holds no credentials. The database address and the deployment configuration are
  kept outside it.

## Supported versions

Only what is deployed from `main` is maintained. There are no older release lines to patch.
