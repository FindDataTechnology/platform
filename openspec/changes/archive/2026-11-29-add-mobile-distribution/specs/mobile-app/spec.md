# Spec Delta

## MODIFIED Requirements

### Requirement: Settings manages the instance, language, and this device

The in-app settings screen SHALL show the connected instance address and its reachability, offer unbind-and-switch (revoking this device's binding then returning to pairing), switch the language between 中文 and English taking effect immediately, and show app version info. The app SHALL follow the system locale at first launch. The settings screen SHALL also offer an explicit update check against the published version manifest: when a newer release exists it SHALL show the new version and a download entry (opened in the system browser), when current it SHALL say so, and a failed check SHALL leave the screen usable with only a local trace.

#### Scenario: unbind and switch instance

- **WHEN** the user chooses unbind in settings
- **THEN** the device's binding is revoked server-side, local pairing state is cleared, and the app returns to the pairing screen

#### Scenario: language switch applies immediately

- **WHEN** the user switches the language in settings
- **THEN** all app copy re-renders in the chosen language without a restart

#### Scenario: update check surfaces a newer release

- **WHEN** the user taps the update check and the published manifest is newer than the running version
- **THEN** the new version and a download entry are shown, and the entry opens the download in the system browser

#### Scenario: update check that fails does not break settings

- **WHEN** the update check cannot read the manifest
- **THEN** settings remains usable, shows no blocking error, and records the failure locally
