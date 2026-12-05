import type { Model } from "mongoose";

/** How long a contact counts as "new" in the status it just moved into. */
export const NEW_IN_STATUS_WINDOW_MS = 24 * 60 * 60 * 1000;

/** Query condition: entered its current status within the last 24 hours. */
export const newInStatusCondition = (now: Date = new Date()) => ({
  statusChangedAt: { $gte: new Date(now.getTime() - NEW_IN_STATUS_WINDOW_MS) },
});

/**
 * Fills `statusChangedAt` for documents saved before it was tracked: the time of the latest
 * status entry in the activity log, else when the document was created. Idempotent.
 */
export const backfillStatusChangedAt = async (model: Model<any>): Promise<number> => {
  const result = await model.updateMany({ statusChangedAt: { $exists: false } }, [
    {
      $set: {
        statusChangedAt: {
          $ifNull: [
            {
              $arrayElemAt: [
                {
                  $map: {
                    input: {
                      $filter: {
                        input: { $ifNull: ["$activityLog", []] },
                        cond: { $eq: ["$$this.type", "status"] },
                      },
                    },
                    in: "$$this.at",
                  },
                },
                -1,
              ],
            },
            "$createdAt",
            new Date(0),
          ],
        },
      },
    },
  ]);
  return result.modifiedCount;
};
