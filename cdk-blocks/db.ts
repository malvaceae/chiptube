import { DatabaseDialect } from "@aws-cdk-blocks/bb-database/kysely";
import type { Database } from "aws-cdk-blocks";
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
    oidc_user_id: string | null;
    email: string;
    username: string;
    display_name: string;
    bio: Generated<string>;
    created_at: TimestampColumn;
    updated_at: TimestampColumn;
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
