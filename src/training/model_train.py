
import os
import numpy as np
import pandas as pd
import librosa
import torch
import unicodedata

from pathlib import Path
from datasets import Dataset
from transformers import (
    AutoProcessor,
    AutoModelForCTC,
    Trainer,
    TrainingArguments,
)


def calculate_cer(references, predictions):
    """Calculate aggregate Character Error Rate using Levenshtein distance."""

    def edit_distance(reference, prediction):
        reference = list(reference)
        prediction = list(prediction)

        previous_row = list(range(len(prediction) + 1))

        for i, ref_char in enumerate(reference, start=1):
            current_row = [i]

            for j, pred_char in enumerate(prediction, start=1):
                insertions = current_row[j - 1] + 1
                deletions = previous_row[j] + 1
                substitutions = previous_row[j - 1] + (
                    ref_char != pred_char
                )

                current_row.append(
                    min(insertions, deletions, substitutions)
                )

            previous_row = current_row

        return previous_row[-1]

    total_errors = 0
    total_characters = 0

    for reference, prediction in zip(references, predictions):
        reference = unicodedata.normalize("NFC", reference)
        prediction = unicodedata.normalize("NFC", prediction)

        total_errors += edit_distance(reference, prediction)
        total_characters += len(reference)

    return total_errors / max(total_characters, 1)


def train_pasketti_model():
    """Fine-tune the Pasketti model on a custom dataset of audio and IPA transcriptions."""

    MODEL_NAME = "drivendata/pasketti-phonetic"

    DATA_DIR = Path(
        r"C:/Users/Jimbo/Desktop/ProcessedPreliminaryData"
    ).resolve()

    TRAIN_DIR = DATA_DIR / "Paidologos"
    VALIDATION_DIR = DATA_DIR / "Penney"

    TRAIN_CSV = TRAIN_DIR / "dataset.csv"
    VALIDATION_CSV = VALIDATION_DIR / "dataset.csv"

    OUTPUT_DIR = "models/pasketti-finetuned"

    SAMPLE_RATE = 16000

    # -------------------------
    # Load the processor/model
    # -------------------------

    processor = AutoProcessor.from_pretrained(MODEL_NAME)
    model = AutoModelForCTC.from_pretrained(MODEL_NAME)

    # Keep model in full precision (fp32)
    model.to(torch.float32)

    # -------------------------
    # Load CSV datasets
    # -------------------------

    train_df = pd.read_csv(TRAIN_CSV)
    validation_df = pd.read_csv(VALIDATION_CSV)

    train_dataset = Dataset.from_pandas(train_df)
    validation_dataset = Dataset.from_pandas(validation_df)

    # -------------------------
    # Check IPA transcriptions for unsupported tokens
    # -------------------------

    def find_unsupported_symbols(df, processor):
        vocab = processor.tokenizer.get_vocab()
        unsupported = set()

        for transcription in df["actual_ipa"].dropna():
            tokens = processor.tokenizer.tokenize(str(transcription))

            for token in tokens:
                if token not in vocab:
                    unsupported.add(token)

        return unsupported

    print("Training unsupported symbols:")
    print(find_unsupported_symbols(train_df, processor))

    print("Validation unsupported symbols:")
    print(find_unsupported_symbols(validation_df, processor))

    # Add missing IPA symbols to the tokenizer
    new_tokens = [
        'ʰ', 'ʲ', 'ɤ', '.', '̩',
        'ʷ', 'a', 'ɡ', 'ʦ', 'ʍ'
    ]

    num_added = processor.tokenizer.add_tokens(new_tokens)

    # Expand the CTC classification head if new tokens were added
    if num_added > 0:
        old_head = model.lm_head

        new_head = torch.nn.Linear(
            old_head.in_features,
            len(processor.tokenizer),
            bias=old_head.bias is not None,
            device=old_head.weight.device,
            dtype=old_head.weight.dtype
        )

        # Preserve existing pretrained weights
        with torch.no_grad():
            new_head.weight[:old_head.out_features].copy_(
                old_head.weight
            )

            if old_head.bias is not None:
                new_head.bias[:old_head.out_features].copy_(
                    old_head.bias
                )

        model.lm_head = new_head
        model.config.vocab_size = len(processor.tokenizer)

        print(f"Added {num_added} IPA tokens.")
        print(f"New vocabulary size: {len(processor.tokenizer)}")

    print(f"Added {num_added} new IPA tokens.")

    # -------------------------
    # Preprocess examples
    # -------------------------

    def preprocess(example, train=True):

        # Resolve the audio file path
        tmp_clip_file = str(example["clip_file"]).replace("\\", "/")
        tmp_clip_file = tmp_clip_file.split("/")[-1]

        clip_path = (
            TRAIN_DIR if train else VALIDATION_DIR
        ) / "clips" / tmp_clip_file

        if not clip_path.is_file():
            raise FileNotFoundError(
                f"Audio file not found: {clip_path}"
            )

        # Load audio
        audio, sr = librosa.load(
            clip_path,
            sr=SAMPLE_RATE,
            mono=True
        )

        # Convert audio into model input features
        inputs = processor(
            audio,
            sampling_rate=SAMPLE_RATE
        )

        # Validate the transcription
        transcription = example["actual_ipa"]

        if pd.isna(transcription):
            raise ValueError(
                f"Missing IPA transcription for audio: {clip_path}"
            )

        transcription = str(transcription).strip()

        if not transcription:
            raise ValueError(
                f"Empty IPA transcription for audio: {clip_path}"
            )

        # Tokenize the IPA transcription
        tokenizer = processor.tokenizer
        tokens = tokenizer.tokenize(transcription)

        # Check whether all tokens exist in the vocabulary
        vocab = tokenizer.get_vocab()

        unsupported_tokens = [
            token for token in tokens
            if token not in vocab
        ]

        if unsupported_tokens:
            raise ValueError(
                f"Unsupported IPA tokens in transcription "
                f"{transcription!r}: {unsupported_tokens}. "
                f"Audio: {clip_path}"
            )

        # Convert tokens into integer IDs
        labels = tokenizer.convert_tokens_to_ids(tokens)

        if any(token_id is None for token_id in labels):
            raise ValueError(
                f"Tokenizer produced None IDs for transcription "
                f"{transcription!r}. Tokens: {tokens}. "
                f"Audio: {clip_path}"
            )

        if not labels:
            raise ValueError(
                f"No tokens generated for transcription: "
                f"{transcription!r}"
            )

        return {
            "input_values": inputs.input_values[0],
            "labels": labels
        }

    train_dataset = train_dataset.map(
        lambda x: preprocess(x, train=True),
        remove_columns=train_dataset.column_names
    )

    validation_dataset = validation_dataset.map(
        lambda x: preprocess(x, train=False),
        remove_columns=validation_dataset.column_names
    )

    # -------------------------
    # Batch padding
    # -------------------------

    class CTCDataCollator:

        def __init__(self, processor):
            self.processor = processor

        def __call__(self, features):

            # Pad audio inputs
            input_features = [
                {"input_values": f["input_values"]}
                for f in features
            ]

            batch = self.processor.pad(
                input_features,
                padding=True,
                return_tensors="pt"
            )

            # Pad labels separately
            label_features = [
                {"input_ids": f["labels"]}
                for f in features
            ]

            labels_batch = self.processor.tokenizer.pad(
                label_features,
                padding=True,
                return_tensors="pt"
            )

            # Replace padding positions with -100
            labels = labels_batch["input_ids"].masked_fill(
                labels_batch["attention_mask"].ne(1),
                -100
            )

            batch["labels"] = labels

            return batch

    data_collator = CTCDataCollator(processor)

    # -------------------------
    # Validation metrics
    # -------------------------

    def compute_metrics(pred):

        predictions = pred.predictions

        if isinstance(predictions, tuple):
            predictions = predictions[0]

        # Convert model logits into predicted token IDs
        predicted_ids = np.argmax(predictions, axis=-1)

        # Replace ignored label positions with the tokenizer's
        # padding token so that the references can be decoded
        label_ids = pred.label_ids.copy()

        label_ids[label_ids == -100] = (
            processor.tokenizer.pad_token_id
        )

        # Decode predictions using CTC collapsing
        predicted_transcriptions = processor.batch_decode(
            predicted_ids,
            group_tokens=True
        )

        # Decode references without CTC collapsing
        reference_transcriptions = processor.batch_decode(
            label_ids,
            group_tokens=False
        )

        # Calculate Character Error Rate
        cer = calculate_cer(
            reference_transcriptions,
            predicted_transcriptions
        )

        return {
            "cer": cer
        }

    # -------------------------
    # Training configuration
    # -------------------------

    training_args = TrainingArguments(
        output_dir=OUTPUT_DIR,

        learning_rate=1e-5,
        per_device_train_batch_size=2,
        per_device_eval_batch_size=2,

        gradient_accumulation_steps=4,

        num_train_epochs=3,

        eval_strategy="epoch",
        save_strategy="epoch",

        logging_steps=10,

        load_best_model_at_end=True,
        metric_for_best_model="eval_cer",
        greater_is_better=False,

        save_total_limit=2,

        fp16=False,
        bf16=False,

        report_to="none"
    )

    # -------------------------
    # Train
    # -------------------------

    
    trainer = Trainer(
        model=model,
        args=training_args,
        train_dataset=train_dataset,
        eval_dataset=validation_dataset,
        data_collator=data_collator,
        compute_metrics=compute_metrics
    )

    trainer.train()

    # -------------------------
    # Evaluate validation dataset
    # -------------------------

    results = trainer.evaluate()

    print("\nValidation Results:")

    for key, value in results.items():
        print(f"{key}: {value}")

    # -------------------------
    # Inspect validation predictions
    # -------------------------

    predictions = trainer.predict(validation_dataset)

    predicted_ids = np.argmax(
        predictions.predictions[0]
        if isinstance(predictions.predictions, tuple)
        else predictions.predictions,
        axis=-1
    )

    label_ids = predictions.label_ids.copy()

    label_ids[label_ids == -100] = (
        processor.tokenizer.pad_token_id
    )

    predicted_text = processor.batch_decode(
        predicted_ids,
        group_tokens=True
    )

    actual_text = processor.batch_decode(
        label_ids,
        group_tokens=False
    )

    print("\nValidation Prediction Examples:")

    for i in range(min(20, len(predicted_text))):
        print(f"\nExample {i + 1}")
        print(f"Actual:    {actual_text[i]}")
        print(f"Predicted: {predicted_text[i]}")

    # -------------------------
    # Save model and processor
    # -------------------------

    trainer.save_model(OUTPUT_DIR)
    processor.save_pretrained(OUTPUT_DIR)

    print(f"\nFine-tuned model saved to {OUTPUT_DIR}")

if __name__ == "__main__":
    train_pasketti_model()
