import { DatabaseDialect } from "@aws-cdk-blocks/bb-database/kysely";
import { setTimeout as delay } from "node:timers/promises";
import { ApiError, DatabaseErrors, isBlocksError, type Database } from "aws-cdk-blocks";
import { Kysely, type ColumnType, type Generated } from "kysely";

type TimestampColumn = ColumnType<Date, Date | string | undefined, Date | string>;
type NullableTimestampColumn = ColumnType<
  Date | null,
  Date | string | null | undefined,
  Date | string | null
>;

export interface DatabaseTables {
  users: {
    id: string;
    deleting_at: NullableTimestampColumn;
    oidc_user_id: string | null;
    account_key: string | null;
    legacy_email_verified: boolean | null;
    legacy_google_sub: string | null;
    email: string;
    username: string;
    display_name: string;
    bio: Generated<string>;
    created_at: TimestampColumn;
    updated_at: TimestampColumn;
  };
  user_handles: {
    username: string;
    user_id: string;
  };
  tunes: {
    id: string;
    user_id: string;
    title: string;
    description: Generated<string>;
    midi_file_key: string;
    status: Generated<string>;
    duration_ms: Generated<number>;
    bpm: Generated<number>;
    track_count: Generated<number>;
    note_count: Generated<number>;
    play_count: Generated<number>;
    like_count: Generated<number>;
    comment_count: Generated<number>;
    thumbnail_json: Generated<string>;
    published_at: NullableTimestampColumn;
    created_at: TimestampColumn;
    updated_at: TimestampColumn;
  };
  tags: {
    id: string;
    slug: string;
    name: string;
  };
  tune_tags: {
    tune_id: string;
    tag_id: string;
    display_name: string | null;
    position: number | null;
  };
  tune_uploads: {
    id: string;
    user_id: string;
    file_size: number;
    content_type: string;
    expires_at: TimestampColumn;
    tune_id: string | null;
    fields_hash: string | null;
  };
  file_cleanup: {
    file_key: string;
    due_at: TimestampColumn;
    collecting: Generated<boolean>;
  };
  tune_likes: {
    tune_id: string;
    user_id: string;
    created_at: TimestampColumn;
  };
  tune_comments: {
    id: string;
    tune_id: string;
    user_id: string;
    body: string;
    deleted_at: NullableTimestampColumn;
    created_at: TimestampColumn;
    updated_at: TimestampColumn;
  };
}

export type AppDatabase = Kysely<DatabaseTables>;

export function createKysely(db: Database): Kysely<DatabaseTables> {
  return new Kysely<DatabaseTables>({
    dialect: new DatabaseDialect(db),
  });
}

export async function write<T>(
  db: AppDatabase,
  change: (tx: AppDatabase) => Promise<T>,
  retryUnique = false,
): Promise<T> {
  // DSQLの競合はコミット時にも起きる。再実行する範囲にはDB操作だけを含める。
  for (let attempt = 0; ; attempt++) {
    try {
      return await db.transaction().execute(change);
    } catch (error) {
      const conflicted = isBlocksError(error, DatabaseErrors.SerializationFailure);
      const duplicate =
        retryUnique && isBlocksError(error, DatabaseErrors.UniqueConstraintViolation);
      if ((!conflicted && !duplicate) || attempt >= 4) throw error;
      await delay(Math.random() * 25 * 2 ** attempt);
    }
  }
}

export async function lockAccount(tx: AppDatabase, id: string) {
  const user = await tx
    .selectFrom("users")
    .select("id")
    .where("id", "=", id)
    .where("deleting_at", "is", null)
    .forUpdate()
    .executeTakeFirst();
  if (!user) throw new ApiError("Account unavailable", 403);
}
