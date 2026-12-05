import { appConfig } from "./config/env";
import { socketServer } from "./infrastructure/lib/socket.io";
import { connectDB, disconnectDB } from "./config/database/connection";
import logger from "./infrastructure/logger/logger";
import { ImportedCustomerModel, migrateRetiredImportedCustomerStatuses } from "./infrastructure/database/importedCustomer/importedCustomerModel";
import { FullStackContactModel, migrateRetiredFullStackContactStatuses } from "./infrastructure/database/fullStackContact/fullStackContactModel";
import { backfillStatusChangedAt } from "./infrastructure/database/shared/statusTiming";
import { migrateOldAssignmentNotifications } from "./infrastructure/database/notification/notificationModel";

const port = parseInt(appConfig.port || "5000", 10);

async function startServer() {
  try {
    await connectDB();

    try {
      const moved = await migrateRetiredImportedCustomerStatuses();
      if (Object.keys(moved).length > 0) {
        logger.info(`Migrated retired lead statuses: ${JSON.stringify(moved)}`);
      }
      const fssMoved = await migrateRetiredFullStackContactStatuses();
      if (Object.keys(fssMoved).length > 0) {
        logger.info(`Migrated retired Full Stack contact statuses: ${JSON.stringify(fssMoved)}`);
      }
    } catch (error) {
      logger.error("Lead status migration failed:", error);
    }

    try {
      const leadsFilled = await backfillStatusChangedAt(ImportedCustomerModel);
      const fssFilled = await backfillStatusChangedAt(FullStackContactModel);
      if (leadsFilled + fssFilled > 0) {
        logger.info(`Backfilled status times: ${leadsFilled} leads, ${fssFilled} Full Stack contacts`);
      }
    } catch (error) {
      logger.error("Status time backfill failed:", error);
    }

    try {
      const rewritten = await migrateOldAssignmentNotifications();
      if (rewritten > 0) logger.info(`Rewrote ${rewritten} old assignment notifications`);
    } catch (error) {
      logger.error("Notification migration failed:", error);
    }

    const server = socketServer.listen(port, () => {
      logger.info(`Server running at ${port}`);
    });

    const shutdown = async () => {
      logger.info("\nShutting down server...");
      await disconnectDB();
      server.close(() => {
        logger.info(" Server stopped");
        process.exit(0);
      });
    };

    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);

  } catch (error) {
    logger.error("Server startup failed:", error);
    process.exit(1);
  }
}

startServer();
