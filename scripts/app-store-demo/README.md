# Summit Ridge Roofing demo job photos

This script adds two synthetic photos to each existing project in **Summit Ridge Roofing (DEMO)**. It looks up the lead's roof type and rotates the views across jobs so shingle, concrete tile, standing-seam metal and commercial TPO each use their own photo set. Sample images are reused within a roof type and do not depict the actual property.

Photos are linked to the project and its lead for the gallery and to the corresponding mobile jobs. The script verifies gallery coverage before committing. A project without a supported roof type is named in the error so its roof system can be assigned before retrying.

## Apply to Summit Ridge

Use the Pitch database serving the existing Summit Ridge demo account. Host the twelve JPGs in `photos/` at an HTTPS URL that each app device can reach. An immutable GitHub raw URL from the published commit is sufficient for the synthetic photos.

```sh
psql "$PITCH_DATABASE_URL" \
  -v photo_base="$PITCH_DEMO_PHOTO_BASE" \
  -f scripts/app-store-demo/seed.sql
```

The stable IDs let you rerun the script without duplicating seeded photos. Check the counts printed by roof type, then open one Summit Ridge project of each roof type from the job list and check the photo gallery in the iOS build.
