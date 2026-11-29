'use client';

import { useState } from 'react';
import { X, Plus } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { createPollAction } from '@/modules/polls/actions';
import { toasts } from '@/lib/utils/toast';

interface InlinePollProps {
  threadId: string;
  canManagePoll: boolean;
  onPollCreated?: (poll: { id: string; threadId: string; question: string; options: string[]; isActive: boolean; expiresAt: Date | null; createdAt: Date }) => void;
  isOpen: boolean;
  onToggle: (isOpen: boolean) => void;
}

const MAX_OPTIONS = 6;
const MIN_OPTIONS = 2;

export function InlinePoll({ threadId, canManagePoll: _canManagePoll, onPollCreated, isOpen, onToggle }: InlinePollProps) {
  const [question, setQuestion] = useState('');
  const [options, setOptions] = useState(['', '']);
  const [expiresAt, setExpiresAt] = useState('');
  const [isSaving, setIsSaving] = useState(false);

  const handleAddOption = () => {
    setOptions([...options, '']);
  };

  const handleRemoveOption = (index: number) => {
    if (options.length <= MIN_OPTIONS) return;
    const newOptions = [...options];
    newOptions.splice(index, 1);
    setOptions(newOptions);
  };

  const handleOptionChange = (index: number, value: string) => {
    const newOptions = [...options];
    newOptions[index] = value;
    setOptions(newOptions);
  };

  const createPoll = async () => {
    if (!question.trim()) {
      toasts.error('Please add a question to your poll');
      return;
    }

    const validOptions = options.filter((option) => option.trim().length > 0);
    if (validOptions.length < MIN_OPTIONS) {
      toasts.error(`Please add at least ${MIN_OPTIONS} options to your poll`);
      return;
    }

    if (validOptions.length > MAX_OPTIONS) {
      toasts.error(`You can add up to ${MAX_OPTIONS} options only`);
      return;
    }

    setIsSaving(true);

    try {
      const result = await createPollAction({
        threadId,
        question,
        options: validOptions,
        expiresAt: expiresAt ? new Date(expiresAt) : undefined,
      });
      
      if (result.error) {
        toasts.error(result.error || 'Failed to create poll');
      } else if (result.data) {
        const pollData = result.data;
        onPollCreated?.({
          ...pollData,
          options: pollData.options as string[],
        });
        toasts.success('Poll created successfully!');
        onToggle(false);
      }
    } catch {
      toasts.serverError();
    } finally {
      setIsSaving(false);
    }
  };

  if (!isOpen) return null;

  const hasMissingRequiredOption = options.slice(0, MIN_OPTIONS).some((opt) => !opt.trim());
  const isCreateDisabled = isSaving || !question.trim() || hasMissingRequiredOption;

  return (
    <div className="space-y-4 p-4 bg-surface rounded-control shadow-linear-lg border border-line">
      <div className="flex items-center justify-between">
        <h3 className="text-lg font-semibold text-ink">Create a Poll</h3>
        <Button variant="ghost" size="icon" aria-label="Close poll creator" onClick={() => onToggle(false)}>
          <X className="h-4 w-4" />
        </Button>
      </div>
      
      <div className="space-y-4">
        <div className="space-y-2">
          <Label htmlFor="inline-poll-question" className="text-sm font-medium">Question</Label>
          <Input 
            id="inline-poll-question"
            value={question} 
            onChange={(e) => setQuestion(e.target.value)} 
            placeholder="Enter your poll question"
          />
        </div>
        
        <div className="space-y-3">
          <Label className="text-sm font-medium">Options</Label>
          {options.map((option, index) => (
            <div key={index} className="flex items-center gap-2">
              <Input
                value={option}
                onChange={(e) => handleOptionChange(index, e.target.value)}
                placeholder={`Option ${index + 1}`}
                aria-label={`Option ${index + 1}`}
              />
              {index >= MIN_OPTIONS && (
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={`Remove option ${index + 1}`}
                  onClick={() => handleRemoveOption(index)}
                >
                  <X className="h-4 w-4" />
                </Button>
              )}
            </div>
          ))}
        </div>
        
        <div className="flex items-center gap-2">
          <Button
            variant="ghost"
            size="sm"
            onClick={handleAddOption}
            disabled={options.length >= MAX_OPTIONS}
          >
            <Plus className="h-4 w-4 mr-1" />
            Add Option
          </Button>
        </div>
        
        <div className="space-y-2">
          <Label htmlFor="inline-poll-expires-at" className="text-sm font-medium">Poll expires at (optional)</Label>
          <Input
            id="inline-poll-expires-at"
            type="datetime-local"
            value={expiresAt}
            onChange={(e) => setExpiresAt(e.target.value)}
          />
        </div>
        
        <div className="flex items-center justify-between pt-2">
          <Button className="w-full" onClick={createPoll} disabled={isCreateDisabled}>
            {isSaving ? 'Creating...' : 'Create Poll'}
          </Button>
        </div>
      </div>
    </div>
  );
}