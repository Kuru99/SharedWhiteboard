import { useState } from 'react'

function WelcomeScreen() {
  const [tutorialOpen, setTutorialOpen] = useState(false)

  return (
    <div className="welcome-screen">
      <h2>シェアホワ へようこそ！</h2>
      <p>左上の「☰」メニューを開いて、ホワイトボードを選択または新規作成してください。</p>

      <button
        className="tutorial-btn"
        onClick={() => setTutorialOpen(true)}
      >
        📖 操作チュートリアルを見る
      </button>

      {tutorialOpen && (
        <div className="tutorial-modal-overlay" onClick={() => setTutorialOpen(false)}>
          <div className="tutorial-modal-content" onClick={(e) => e.stopPropagation()}>
            <h3>🎨 操作チュートリアル</h3>
            <ul className="tutorial-list">
              <li><strong>基本操作:</strong> 左上の「☰」からボードを作成，または選択してお絵描きスタート！</li>
              <li><strong>パブリック / プライベート:</strong> ボード作成時に公開範囲を選択できます。プライベートはパスワードで入室。</li>
              <li><strong>招待リンク:</strong> 編集者は「🔗 招待」ボタンから招待URLを共有できます。</li>
              <li><strong>パレットの移動:</strong> パレット内の「🔒」を押すと，パレットが移動モードになり，自由にドラッグして移動できます．</li>
              <li><strong>ツールの非表示:</strong> パレットが邪魔な時は「非表示」をタップ．画面右上の「表示」で元に戻せます．</li>
              <li><strong>画面の移動:</strong> PCは右クリックでドラッグ，スマホは「2本指」でのドラッグで画面を移動できます．</li>
              <li><strong>ペンと消しゴム:</strong> ✏️と🧽を押すと，それぞれ描画モードと消しゴムモードになります．</li>
              <li><strong>テキスト入力:</strong> 「🔤」をタップすると，文字をキーボード入力できるようになります．</li>
            </ul>
            <button className="tutorial-close-btn" onClick={() => setTutorialOpen(false)}>
              閉じる
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

export default WelcomeScreen
