# gdrive-fetcher

Reusable CLI for fetching configured Google Drive files and folders.

## Setup

Create a Google Cloud OAuth client for a desktop app, then save it:

```bash
gdrive-fetcher set-console-app --file ./google-oauth-client.json
gdrive-fetcher login
```

Credentials are stored under `~/.config/gdrive-fetcher/`.

## Config

Create `gdrive-fetcher.config.json`:

```json
{
  "fileSyncs": [
    {
      "key": "budget",
      "name": "Budget",
      "fileId": "https://docs.google.com/spreadsheets/d/example/edit",
      "outputPath": "data/Budget.xlsx"
    }
  ],
  "folderSyncs": [
    {
      "key": "notes",
      "name": "Notes",
      "driveFolderId": "https://drive.google.com/drive/folders/example",
      "outputDir": "notes",
      "recursive": true
    }
  ]
}
```

## Usage

```bash
gdrive-fetcher fetch --config ./gdrive-fetcher.config.json
gdrive-fetcher fetch --only budget,notes
gdrive-fetcher fetch --files-only
gdrive-fetcher fetch --folders-only
```

Google Docs are saved as Markdown, Google Sheets are exported as `.xlsx`, and uploaded Drive files are downloaded as-is. Unsupported Google-native files are skipped with a warning.
