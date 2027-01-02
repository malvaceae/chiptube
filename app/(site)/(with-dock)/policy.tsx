"use client";

import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";
import "./policy.css";

const contact = {
  ja: { heading: "お問い合わせ", link: "運営者のGitHubプロフィール (@malvaceae)" },
  en: { heading: "Contact", link: "Operator’s GitHub profile (@malvaceae)" },
};

const sections = {
  terms: {
    ja: [
      [
        "作品を投稿するとき",
        "投稿に必要な権利や許可があることを確認してください。公開すると、誰でもMIDIファイルを再生・保存できます。楽曲や編曲、演奏データをこの形で共有できることを、公開前に確認してください。",
      ],
      [
        "作品の権利",
        "投稿後も作品の権利は作者に残ります。投稿時にChipTubeに許可するのは、作品の保存と、選んだ公開範囲での表示・再生・ダウンロードに必要な利用だけです。",
      ],
      [
        "MIDIファイルを利用するとき",
        "個人での鑑賞や練習には、法令や権利者が認める範囲で利用してください。ダウンロードできても、再投稿や再配布まで許可されているとは限りません。共有する前に必要な許可を得てください。",
      ],
      [
        "禁止事項と対応",
        "他の人の権利を侵害する行為、なりすまし、嫌がらせ、スパム、サービスの運営を妨げる行為は禁止します。違反の内容や影響に応じて、投稿の非公開や削除、利用の制限を行うことがあります。",
      ],
    ],
    en: [
      [
        "Posting a tune",
        "Make sure you have the rights or permissions you need to upload a tune. Anyone can play and download a published MIDI file. Before publishing, check that you can share the composition, arrangement, and performance data this way.",
      ],
      [
        "Rights to your work",
        "Creators keep their rights when they post. By uploading a tune, you give ChipTube permission to use it only as needed to store and display it and enable playback and downloads according to your visibility settings.",
      ],
      [
        "Using MIDI files",
        "For personal listening or practice, follow applicable law and the permissions granted by the rights holders. Being able to download a file does not give you permission to repost or redistribute it. Get any permission you need before sharing.",
      ],
      [
        "Conduct and moderation",
        "Do not infringe anyone’s rights, impersonate others, harass people, send spam, or disrupt the service. Depending on the violation and its impact, we may hide or remove posts or limit access to ChipTube.",
      ],
    ],
  },
  privacy: {
    ja: [
      [
        "Googleでのログイン",
        "ChipTubeはGoogleからアカウントID、メールアドレスとその確認状況、名前やプロフィール画像のURLなどを受け取ります。ログイン時にこのURLを非公開で保存・更新します。Googleの画像は取得も表示もしません。本人確認とアカウント管理のためにIDと登録時の確認済みメールアドレスを保存します。ログイン状態を保つために、プロフィール情報とログイン情報も保存します。",
      ],
      [
        "データの処理と共有",
        "本人確認にはGoogleを、サイトの配信やデータの処理・保存にはAmazon Web Services (AWS) を利用します。ログイン用のID、メールアドレス、Googleのプロフィール画像のURLは公開しません。サイトにアクセスすると、IPアドレス、ブラウザの種類、アクセスしたページのURLが記録されます。URLには検索語が含まれることがあります。",
      ],
      [
        "投稿と公開範囲",
        "ChipTubeのユーザー名、表示名、自己紹介、自分でアップロードして保存したプロフィール画像、公開作品へのコメントは誰でも見られます。旧版で公開していたニックネームは表示名として引き継ぎます。初期設定のままだとGoogleの名前の場合があります。表示名は検索結果や共有画像にも表示されることがあり、プロフィール設定で変更できます。投稿時には下書きも含め、MIDIファイル、タイトル、説明、タグをサーバーに保存します。下書きは他の利用者には表示されません。公開作品は誰でもタイトル、説明、タグを閲覧でき、MIDIファイルを再生・保存できます。公開を取り消しても、保存済みのコピーは回収できません。",
      ],
      [
        "いいねと再生回数",
        "いいねはアカウントに記録し、公開作品ごとにいいねの数と再生回数を表示します。公開作品のページを開くと、再生しなくても再生回数に数えます。",
      ],
      [
        "Cookieと端末への保存",
        "ログインと表示設定にCookieを使います。再生回数の重複を減らすため、ログイン中はアカウントを、ログインしていないときはChipTubeが設定するCookieを使います。ブラウザには言語と配色を保存し、検索や投稿を再開するための情報を一時的に保存します。Studioで端末に保存したプロジェクト自体は送信しません。Studioから投稿するときに送信するのは、書き出したMIDIファイルと投稿内容だけです。",
      ],
      [
        "アカウントの削除",
        "「プロフィール設定」から「アカウントを削除」を選べます。アカウントを削除すると、プロフィールと画像、作品、下書き、MIDIファイル、いいね、コメントも削除されます。削除が中断した場合は「削除を再開」を選んでください。他の端末でもログインしていた場合、そのログイン情報は削除後も一時的に残ることがあります。端末のStudioプロジェクトは残ります。",
      ],
    ],
    en: [
      [
        "Signing in with Google",
        "ChipTube receives your account ID, email address, and profile details such as your name and profile picture URL from Google. We privately store and update this URL when you sign in. We do not fetch or display the Google picture. Google also tells us whether it has verified your email address. We save your ID and the verified email address you registered with to identify you and manage your account. We also save profile and sign-in information to keep you signed in.",
      ],
      [
        "Processing and sharing data",
        "We use Google to verify your identity and Amazon Web Services (AWS) to deliver the site and process and store data. We keep your sign-in ID, email address and Google profile picture URL private. When you visit, we log your IP address, browser type, and the URLs of the pages you request. These URLs may include your search terms.",
      ],
      [
        "Posts and visibility",
        "Anyone can see your ChipTube username, display name, bio, profile picture you upload and save, and comments on public tunes. We keep your public nickname from the previous version as your display name. This may be your Google name if you kept the default. Your display name may appear in search results and sharing previews. You can change it in your profile settings. We store the MIDI file, title, description, and tags on the server for every upload, including drafts. Other users cannot see your drafts. Anyone can see a public tune’s title, description, and tags and play or download its MIDI file. Making a tune private cannot recall copies already saved.",
      ],
      [
        "Likes and views",
        "We save your likes to your account. For each public tune, we show likes and views. We count opens of a public tune’s watch page even if playback never starts.",
      ],
      [
        "Cookies and device storage",
        "We use cookies for sign-in and display preferences. To reduce repeat view counts, we use your account when you’re signed in and a cookie set by ChipTube when you’re signed out. Your browser saves your language and theme and temporarily stores information to resume searches and uploads. Your saved Studio project stays on your device. When you upload from Studio, you send only the exported MIDI file and post details.",
      ],
      [
        "Deleting your account",
        "Choose “Delete Account” under “Edit profile”. Deleting your account also removes your profile and picture, tunes, drafts, MIDI files, likes, and comments. If the process stops, choose “Resume deletion”. If you were signed in on other devices, sign-in information from those devices may remain temporarily after deletion. Studio projects stay on your device.",
      ],
    ],
  },
};

export function Policy({ page }: { page: keyof typeof sections }) {
  const locale = useLocale();
  return (
    <main id="body" className="frame subpage" tabIndex={-1}>
      <h1>{t(locale, page)}</h1>
      <div className="stack policy">
        {sections[page][locale].map(([heading, text]) => (
          <section key={heading}>
            <h2>{heading}</h2>
            <p>{text}</p>
          </section>
        ))}
        <section>
          <h2>{contact[locale].heading}</h2>
          <p>
            <a href="https://github.com/malvaceae">{contact[locale].link}</a>
          </p>
        </section>
      </div>
    </main>
  );
}
