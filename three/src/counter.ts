import "./style.css";
import {
  MAX_WORD_LENGTH,
  addWord,
  publishWindowWords,
  readWindowWords,
} from "./word-state";

function getElement<T extends Element>(selector: string) {
  const element = document.querySelector<T>(selector);
  if (!element) {
    throw new Error(`The required word form element "${selector}" was not found.`);
  }
  return element;
}

const form = getElement<HTMLFormElement>("#word-form");
const input = getElement<HTMLInputElement>("#word-input");
input.maxLength = MAX_WORD_LENGTH;
const list = getElement<HTMLUListElement>("#word-list");
const status = getElement<HTMLParagraphElement>("#word-status");

let words = readWindowWords();

function renderWordList() {
  list.replaceChildren();

  words.forEach((word, index) => {
    const item = document.createElement("li");
    const label = document.createElement("span");
    const removeButton = document.createElement("button");

    label.textContent = word;
    removeButton.type = "button";
    removeButton.className = "word-remove";
    removeButton.textContent = "×";
    removeButton.setAttribute("aria-label", `Verwijder ${word}`);
    removeButton.addEventListener("click", () => {
      words = publishWindowWords(words.filter((_, wordIndex) => wordIndex !== index));
      renderWordList();
      status.textContent = `${word} is uit het raam verwijderd.`;
    });

    item.append(label, removeButton);
    list.append(item);
  });

}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  const word = input.value.trim().toLocaleUpperCase();

  if (!word) {
    status.textContent = "Typ eerst een woord.";
    input.focus();
    return;
  }

  try {
    words = addWord(word);
  } catch (error) {
    if (!(error instanceof RangeError)) {
      throw error;
    }

    status.textContent = error.message;
    input.focus();
    return;
  }

  renderWordList();
  status.textContent = `${word} is aan het raam toegevoegd.`;
  input.value = "";
  input.focus();
});

words = publishWindowWords(words);
renderWordList();
